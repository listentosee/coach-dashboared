import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// POST /api/messaging/conversations/[id]/archive - Archive all messages in a conversation
// Sets archived_at on every message via message_user_state.
// The conversation is "archived" when ALL its messages have archived_at set.
// When a new message arrives (no archived_at), the conversation pops back into the inbox.
const conversationParamSchema = z.object({ id: z.string().uuid() })
const optionalMessageIdSchema = z.string().regex(/^\d+$/).nullable()

export const POST = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)

    // Archive all messages and mark conversation as read (handled in the RPC)
    const { error } = await supabase.rpc('archive_all_messages_in_conversation', {
      p_conversation_id: id,
      p_user_id: user.id
    })

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Archive conversation error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// DELETE /api/messaging/conversations/[id]/archive - Unarchive conversation or single message
// If ?messageId=xxx is provided, unarchive that single message
// If no messageId, unarchive all messages in the conversation
export const DELETE = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)
    const messageId = optionalMessageIdSchema.parse(req.nextUrl.searchParams.get('messageId') || null)

    if (messageId) {
      // Unarchive a single message
      const { error: unarchiveError } = await supabase.rpc('unarchive_message_user', {
        p_message_id: messageId
      })

      if (unarchiveError) {
        return apiError("INVALID_REQUEST", "Could not unarchive the conversation", 400)
      }

      // Mark as read - restored messages should not appear as unread
      const { error: readError } = await supabase
        .from('message_read_receipts')
        .upsert({
          message_id: messageId,
          user_id: user.id,
          read_at: new Date().toISOString()
        }, {
          onConflict: 'message_id,user_id'
        })

      if (readError) {
        logger.error('Failed to mark restored message as read')
      }
    } else {
      // Unarchive all messages in the conversation by clearing archived_at
      // First fetch message IDs, then update (.in() requires an array, not a subquery)
      const { data: messageRows, error: msgError } = await supabase
        .from('messages')
        .select('id')
        .eq('conversation_id', id)

      if (msgError) {
        return apiError("INVALID_REQUEST", "Could not load conversation messages", 400)
      }

      const messageIds = (messageRows ?? []).map((m: { id: string }) => m.id)
      if (messageIds.length === 0) {
        return NextResponse.json(success({ success: true }))
      }

      const { error: stateError } = await supabase
        .from('message_user_state')
        .update({ archived_at: null })
        .eq('user_id', user.id)
        .in('message_id', messageIds)

      if (stateError) {
        return apiError("INVALID_REQUEST", "Could not update the conversation state", 400)
      }
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Unarchive error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
