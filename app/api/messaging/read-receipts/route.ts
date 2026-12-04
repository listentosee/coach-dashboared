import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// POST /api/messaging/read-receipts
// The POST body carries an array of message UUID strings.
const readReceiptSchema = z.object({
  messageIds: z.array(z.string().trim().uuid()).min(1),
})

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { messageIds } = readReceiptSchema.parse(await req.json().catch(() => null))

    const rows = messageIds.map((messageId) => ({
      message_id: messageId,
      user_id: user.id,
    }))

    const { data, error } = await supabase
      .from('message_read_receipts')
      .upsert(rows, { onConflict: 'message_id,user_id', ignoreDuplicates: true })
      .select('message_id')

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ success: true, marked_count: data?.length ?? 0 }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Read receipts POST error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// GET /api/messaging/read-receipts accepts a comma-separated list of message UUIDs.
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const messageIdsParam = req.nextUrl.searchParams.get('messageIds')
    if (!messageIdsParam) {
      return apiError("INVALID_REQUEST", "Message IDs required", 400)
    }

    const ids = messageIdsParam
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    if (ids.length === 0) {
      return apiError("INVALID_REQUEST", "No valid message IDs", 400)
    }

    const { data, error } = await supabase
      .from('message_read_receipts')
      .select('message_id, read_at')
      .eq('user_id', user.id)
      .in('message_id', ids as any)

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ receipts: data || [] }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Read receipts GET error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
