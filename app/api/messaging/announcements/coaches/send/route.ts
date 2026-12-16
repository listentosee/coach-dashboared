import { Marked } from 'marked';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { enqueueJob } from '@/lib/jobs/queue';
import { logger } from '@/lib/logging/safe-logger';
import { resolveCoachRecipients } from '@/lib/messaging/coach-announcement';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';

// POST /api/messaging/announcements/coaches/send
// Admin-only. Emails and/or posts an inbox announcement to all enabled coaches or picked coaches.
// Spec: docs/superpowers/specs/2026-12-16-mailer-coach-sends-design.md §3.4

const requestBodySchema = z.object({
  subject: z.string().min(1, 'Subject is required'),
  body: z.string().min(1, 'Body is required'),
  dryRun: z.boolean().optional(),
  coachIds: z.array(z.string().uuid()).min(1).optional(),
  sendEmail: z.boolean(),
  postToInbox: z.boolean(),
}).refine((value) => value.sendEmail || value.postToInbox, { message: 'Choose email or the coach inbox' });

const reselectRecipients = () =>
  apiError('INVALID_REQUEST', 'No selected coach can receive this. Reselect recipients.', 400);

const emailMarkdown = new Marked({ gfm: true, breaks: true });

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new AuthError('NOT_AUTHENTICATED');
    if (!(await isUserAdmin(supabase, user.id))) throw new AuthError('INSUFFICIENT_ROLE');

    const { subject, body, dryRun, coachIds, sendEmail, postToInbox } =
      requestBodySchema.parse(await req.json().catch(() => null));

    const workload = getServiceRoleSupabaseClient();
    const resolution = await resolveCoachRecipients(workload, { coachIds: coachIds ?? null });
    const emailRecipients = sendEmail ? resolution.recipients : [];
    const inboxRecipientIds = postToInbox ? resolution.enabledCoachIds : [];
    const skippedReasons: Record<string, number> = {};
    for (const skip of resolution.skipped) skippedReasons[skip.reason] = (skippedReasons[skip.reason] ?? 0) + 1;
    const counts = {
      emailRecipientCount: emailRecipients.length,
      inboxRecipientCount: inboxRecipientIds.length,
      skippedCount: resolution.skipped.length,
      skippedReasons,
    };

    if (dryRun) return NextResponse.json(success(counts));

    if (resolution.enabledCoachIds.length === 0) {
      return reselectRecipients();
    }

    const now = new Date().toISOString();
    const { data: campaign, error: campaignError } = await workload
      .from('competitor_announcement_campaigns')
      .insert({
        subject,
        body_markdown: body,
        body_html: await emailMarkdown.parse(body),
        created_by: user.id,
        audience: 'coaches',
        post_to_inbox: postToInbox,
        send_email: sendEmail,
        coach_recipient_ids: coachIds ?? null,
        status: sendEmail ? 'pending' : 'sent',
        completed_at: sendEmail ? null : now,
      })
      .select('id')
      .single();
    if (campaignError || !campaign) {
      logger.error('[coach-announcement] Failed to create campaign');
      return apiError('INTERNAL_ERROR', 'Failed to create campaign', 500);
    }
    const campaignId: string = campaign.id;

    const campaigns = () => workload.from('competitor_announcement_campaigns');
    const markFailed = async () => {
      const { error } = await campaigns().update({ status: 'failed' }).eq('id', campaignId);
      if (error) logger.error('[coach-announcement] Failed to mark campaign failed');
    };
    const finish = async (postedToInbox: boolean, emailQueued: boolean) => {
      try {
        const { error } = await workload.from('activity_logs').insert({
          user_id: user.id,
          action: 'admin_coach_announcement_sent',
          entity_type: 'announcement_campaign',
          entity_id: campaignId,
          metadata: {
            channels: [...(sendEmail ? ['email'] : []), ...(postToInbox ? ['inbox'] : [])],
            email_recipient_count: counts.emailRecipientCount,
            inbox_recipient_count: counts.inboxRecipientCount,
            skipped_count: counts.skippedCount,
          },
        });
        if (error) logger.error('[coach-announcement] Activity write failed');
      } catch {
        logger.error('[coach-announcement] Activity write failed');
      }
      return NextResponse.json(success({ campaignId, ...counts, postedToInbox, emailQueued }));
    };

    // ----- Inbox announcement (admin session: the broadcast checks the caller is an admin) -----
    if (postToInbox) {
      const { data: conversationId, error: rpcError } = await supabase.rpc('create_announcement_and_broadcast', {
        p_title: subject, p_body: body, p_recipient_ids: inboxRecipientIds,
      });
      if (rpcError || !conversationId) {
        logger.error('[coach-announcement] Inbox announcement failed');
        await markFailed();
        // Raised by the broadcast function when every listed coach has since been disabled.
        if (rpcError?.message === 'No eligible recipients') return reselectRecipients();
        return apiError('INTERNAL_ERROR', 'Failed to post to the coach inbox', 500);
      }
      const { error: linkError } = await campaigns().update({ inbox_conversation_id: conversationId }).eq('id', campaignId);
      if (linkError) logger.error('[coach-announcement] Failed to link inbox conversation');
    }

    if (!sendEmail) return finish(true, false);

    // ----- Email: recipient rows, then the shared dispatch job -----
    const emailNotQueued = async () => {
      await markFailed();
      if (postToInbox) return finish(true, false);
      return apiError('INTERNAL_ERROR', 'Failed to queue email', 500);
    };

    if (emailRecipients.length > 0) {
      const { error: recipientError } = await workload.from('coach_announcement_recipients').insert(
        emailRecipients.map((recipient) => ({
          campaign_id: campaignId, coach_id: recipient.coachId, email: recipient.email, status: 'queued',
        })),
      );
      if (recipientError) {
        logger.error('[coach-announcement] Failed to insert recipients');
        return emailNotQueued();
      }
    }

    try {
      await enqueueJob({ taskType: 'competitor_announcement_dispatch', payload: { campaignId } });
    } catch {
      logger.error('[coach-announcement] Email dispatch queueing could not be confirmed');
      return emailNotQueued();
    }

    logger.info('[coach-announcement] Campaign created');
    return finish(postToInbox, true);
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('[coach-announcement] Unexpected error');
    return apiError('INTERNAL_ERROR', 'Internal server error', 500);
  }
});
