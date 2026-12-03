import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

// Admin-only: post a message to the global Announcements conversation
// Ensures the announcements conversation exists and all coaches are members.
const announcementSchema = z.object({
  title: z.string().nullish(),
  body: z.string().refine((value) => value.trim().length > 0),
})

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('announcement authentication', authError)
    if (authError || !user) throw new AuthError("NOT_AUTHENTICATED")

    const isAdmin = await isUserAdmin(supabase, user.id)
    if (!isAdmin) throw new AuthError("INSUFFICIENT_ROLE")

    const { title, body } = announcementSchema.parse(await req.json().catch(() => null))

    const { data: newId, error: rpcErr } = await supabase
      .rpc('create_announcement_and_broadcast', { p_title: title || 'Announcement', p_body: body })
    if (rpcErr) {
      logMessagingFailure('announcement send', rpcErr)
      return apiError("INVALID_REQUEST", "Failed to send announcement", 400)
    }

    return NextResponse.json(success({ ok: true, conversationId: newId }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logMessagingFailure('announcement unexpected', error)
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
