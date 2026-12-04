import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Mark conversation as read: update last_read_at for the current user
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

    // Prefer new watermark RPC; fallback to legacy if missing
    let { error: rpcErr } = await supabase.rpc('mark_conversation_read_v2', { p_conversation_id: id })
    if (!rpcErr) return NextResponse.json(success({ ok: true }))

    // Legacy fallback
    const legacy = await supabase.rpc('mark_conversation_read', { p_conversation_id: id })
    if (!legacy.error) return NextResponse.json(success({ ok: true }))

    // Fallback: direct update using the latest message timestamp
    const { data: lastMsg, error: msgErr } = await supabase
      .from('messages')
      .select('created_at')
      .eq('conversation_id', id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (msgErr) return apiError("INVALID_REQUEST", "Could not load the latest message", 400)

    const targetTs = lastMsg?.created_at || new Date().toISOString()

    const { error } = await supabase
      .from('conversation_members')
      .update({ last_read_at: targetTs as any })
      .eq('conversation_id', id)
      .eq('user_id', user.id)
    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ ok: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Mark read error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
