import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Create a multi-member conversation (treated as 'dm' type; members can post)
// Body: { userIds: string[], title?: string }
const groupSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1),
  title: z.string().nullish(),
})

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { userIds, title } = groupSchema.parse(await req.json().catch(() => null))

    // Ensure creator is included
    const uniqueIds = Array.from(new Set([user.id, ...userIds]))

    const { data: newId, error: rpcErr } = await supabase.rpc('create_group_conversation', {
      p_user_ids: uniqueIds,
      p_title: title || null,
    })
    if (rpcErr || !newId) return apiError("INVALID_REQUEST", "Failed to create group", 400)

    return NextResponse.json(success({ conversationId: newId }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Create group conversation error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
