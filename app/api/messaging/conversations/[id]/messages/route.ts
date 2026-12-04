import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { enqueueJob } from '@/lib/jobs/queue'

// Fetch messages for a conversation (RLS enforced)
export const GET = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = await context.params

    const url = new URL(req.url)
    const limit = parseInt(url.searchParams.get('limit') || '500', 10)
    const includeArchived = url.searchParams.get('includeArchived') === 'true'

    // Use FERPA-compliant function that includes per-user state (flagged, archived_at)
    // If includeArchived=true, fetch directly with LEFT JOIN to get archived_at field
    let messages: any[] | null = null
    let error: any = null

    if (includeArchived) {
      // Fetch all messages including archived ones with per-user state
      // Use a manual query since we need to filter message_user_state by current user
      const { data: allMessages, error: fetchError } = await supabase
        .from('messages')
        .select('id, conversation_id, sender_id, body, created_at, parent_message_id, high_priority')
        .eq('conversation_id', id)
        .order('created_at', { ascending: false })
        .limit(Math.min(Math.max(limit, 1), 1000))

      if (fetchError) {
        error = fetchError
        messages = []
      } else {
        // Fetch profiles and user state separately
        const messageIds = (allMessages || []).map(m => m.id)
        const senderIds = [...new Set((allMessages || []).map(m => m.sender_id))]

        const [profilesRes, stateRes] = await Promise.all([
          supabase.from('profiles').select('id, first_name, last_name, email').in('id', senderIds),
          supabase.from('message_user_state').select('message_id, flagged, archived_at').in('message_id', messageIds).eq('user_id', user.id)
        ])

        const profileMap = new Map((profilesRes.data || []).map(p => [p.id, p]))
        const stateMap = new Map((stateRes.data || []).map(s => [s.message_id, s]))

        messages = (allMessages || []).map((row: any) => {
          const profile = profileMap.get(row.sender_id)
          const state = stateMap.get(row.id)
          return {
            id: row.id,
            conversation_id: row.conversation_id,
            sender_id: row.sender_id,
            body: row.body,
            created_at: row.created_at,
            parent_message_id: row.parent_message_id,
            sender_name: profile ? `${profile.first_name} ${profile.last_name}` : null,
            sender_email: profile?.email || null,
            flagged: state?.flagged || false,
            archived_at: state?.archived_at || null,
            high_priority: row.high_priority ?? false,
          }
        })
      }
    } else {
      // Use function that filters out archived messages
      const result = await supabase
        .rpc('get_conversation_messages_with_state', { p_conversation_id: id, p_user_id: user.id })
      messages = result.data
      error = result.error
    }

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    const normalized = (messages || []).map((row: any) => ({
      ...row,
      id: `${row.id}`,
      parent_message_id: row.parent_message_id != null ? `${row.parent_message_id}` : null,
    }))
    return NextResponse.json(success({ messages: normalized }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Get messages error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// Send a message to a conversation (server-side transaction; RLS enforces authorizations)
const messageSchema = z.object({
  body: z.string().refine((value) => value.trim().length > 0),
  parentMessageId: z.union([z.string().trim().regex(/^\d*$/), z.number().int().positive()]).nullish(),
  highPriority: z.boolean().nullish(),
})

const conversationParamSchema = z.object({ id: z.string().uuid() })

export const POST = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('message authentication', authError)
    if (authError || !user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)

    const { body, parentMessageId, highPriority } = messageSchema.parse(await req.json().catch(() => null))

    let normalizedParentId: string | null = null
    if (parentMessageId != null) {
      const asString = typeof parentMessageId === 'number' ? parentMessageId.toString() : String(parentMessageId).trim()
      if (asString.length > 0) {
        normalizedParentId = asString
      }
    }

    const payload: Record<string, any> = {
      conversation_id: id,
      sender_id: user.id,
      body,
      high_priority: highPriority ?? false,
    }
    if (normalizedParentId) {
      payload.parent_message_id = normalizedParentId
    }

    // The message insert binds the uploader's attachments in the same database transaction.
    const { data: inserted, error } = await supabase
      .from('messages')
      .insert(payload)
      .select('id, created_at')
      .single()

    if (error) {
      logMessagingFailure('message insert', error)
      return apiError("FORBIDDEN", "Failed to send message", 403)
    }

    // Enqueue admin alerts for this conversation (exclude sender). Use service-role client because RLS on queue is service-only.
    try {
      const serviceClient = getServiceRoleSupabaseClient();

      const { data: members } = await serviceClient
        .from('conversation_members')
        .select('user_id')
        .eq('conversation_id', id)
        .neq('user_id', user.id);

      const memberIds = (members || []).map((m: any) => m.user_id);
      if (memberIds.length > 0) {
        const { data: admins } = await serviceClient
          .from('profiles')
          .select('id, role')
          .in('id', memberIds)
          .eq('role', 'admin');

        const adminRows = (admins || []).map((admin: any) => ({
          recipient_id: admin.id,
          message_id: inserted.id,
        }));

        if (adminRows.length > 0) {
          // Use upsert to avoid duplicates if retried
          await serviceClient
            .from('admin_alert_queue')
            .upsert(adminRows, { onConflict: 'recipient_id,message_id' });

          if (highPriority === true) {
            await enqueueJob({
              taskType: 'admin_alert_dispatch',
              payload: { roles: ['admin'], force: true, windowMinutes: 5 },
            });
          }
        }
      }
    } catch (queueErr) {
      logMessagingFailure('message alert queue', queueErr)
      // Do not block message send on alert queue
    }

    return NextResponse.json(success({ ok: true, id: inserted.id, created_at: inserted.created_at }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logMessagingFailure('message unexpected', error)
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
