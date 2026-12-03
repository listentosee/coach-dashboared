import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

type DraftRow = {
  id: string
  mode: 'dm' | 'group' | 'announcement' | 'reply' | 'forward'
  body: string
  subject: string | null
  high_priority: boolean | null
  dm_recipient_id: string | null
  group_recipient_ids: string[] | null
  conversation_id: string | null
  thread_id: string | null
  updated_at: string
}

const mapDraft = (row: DraftRow) => ({
  id: row.id,
  mode: row.mode,
  body: row.body,
  subject: row.subject ?? '',
  highPriority: row.high_priority ?? false,
  dmRecipientId: row.dm_recipient_id ?? null,
  groupRecipientIds: row.group_recipient_ids ?? [],
  conversationId: row.conversation_id ?? null,
  threadId: row.thread_id ?? null,
  updatedAt: row.updated_at,
})

export const GET = apiHandler(async () => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { data, error } = await supabase
      .from('message_drafts')
      .select('id, mode, body, subject, high_priority, dm_recipient_id, group_recipient_ids, conversation_id, thread_id, updated_at')
      .order('updated_at', { ascending: false })

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ drafts: (data || []).map(mapDraft) }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('List drafts error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

const draftSchema = z.object({
  id: z.string().uuid().nullish(),
  mode: z.enum(['dm', 'group', 'announcement', 'reply', 'forward']),
  body: z.string().nullish(),
  subject: z.string().nullish(),
  highPriority: z.boolean().nullish(),
  dmRecipientId: z.string().uuid().nullish(),
  groupRecipientIds: z.array(z.string().uuid()).nullish(),
  conversationId: z.string().uuid().nullish(),
  threadId: z.string().nullish(),
})

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const body = draftSchema.parse(await req.json().catch(() => null))

    const payload = {
      id: body.id ?? undefined,
      user_id: user.id,
      mode: body.mode,
      body: body.body ?? '',
      subject: body.subject ?? '',
      high_priority: body.highPriority ?? false,
      dm_recipient_id: body.dmRecipientId ?? null,
      group_recipient_ids: body.groupRecipientIds ?? [],
      conversation_id: body.conversationId ?? null,
      thread_id: body.threadId ?? null,
    }

    const { data, error } = await supabase
      .from('message_drafts')
      .upsert(payload, { onConflict: 'id' })
      .select('id, mode, body, subject, high_priority, dm_recipient_id, group_recipient_ids, conversation_id, thread_id, updated_at')
      .single()

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ draft: mapDraft(data as DraftRow) }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Upsert draft error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
