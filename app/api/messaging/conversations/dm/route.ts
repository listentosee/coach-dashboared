import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// ALWAYS create a NEW DM conversation - each conversation is a distinct thread
const directConversationSchema = z.object({
  userId: z.string().uuid(),
  title: z.string().nullish(),
})

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const currentUserId = user.id

    const { userId: otherUserId, title } = directConversationSchema.parse(await req.json().catch(() => null))
    if (otherUserId === currentUserId) return apiError("INVALID_REQUEST", "Cannot DM self", 400)

    // Use the server function to create DM conversation with proper RLS handling
    const { data: conversationId, error: createErr } = await supabase
      .rpc('create_dm_conversation', {
        p_other_user_id: otherUserId,
        p_title: title || null
      })

    if (createErr || !conversationId) {
      return apiError("INVALID_REQUEST", "Failed to create conversation", 400)
    }

    return NextResponse.json(success({ conversationId }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Create DM error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
