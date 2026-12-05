import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { Marked, marked } from 'marked';
import { defaultUrlTransform } from 'react-markdown';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { resolveRecipients } from '@/lib/messaging/competitor-announcement';
import { enqueueJob } from '@/lib/jobs/queue';

// ---------------------------------------------------------------------------
// Request body schema
// ---------------------------------------------------------------------------

const requestBodySchema = z.object({
  subject: z.string().min(1, 'Subject is required'),
  body: z.string().min(1, 'Body is required'),
  dryRun: z.boolean().optional(),
  coachId: z.string().uuid().optional(),
  audience: z.enum(['game_platform', 'all']).optional(),
  postToDashboard: z.boolean().optional(),
  sendEmail: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Configure marked for GFM (GitHub Flavored Markdown)
// ---------------------------------------------------------------------------

marked.use({ gfm: true, breaks: true });

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

const dashboardMarkdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const url = defaultUrlTransform(href.trim());
      if (!url) return label;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(url)}"${titleAttr}>${label}</a>`;
    },
    image({ href, title, text }) {
      const label = escapeHtml(text);
      const url = defaultUrlTransform(href.trim());
      if (!url) return label;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(url)}" alt="${label}"${titleAttr}>`;
    },
  },
});

// ---------------------------------------------------------------------------
// POST /api/messaging/announcements/competitors/send
// ---------------------------------------------------------------------------

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    // ----- Auth -----
    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError("INSUFFICIENT_ROLE");
    }

    // ----- Validate request body -----
    const rawBody = await req.json();
    const {
      subject, body: markdownBody, dryRun, coachId, audience,
      postToDashboard: requestedDashboard, sendEmail: requestedEmail,
    } = requestBodySchema.parse(rawBody);
    const postToDashboard = requestedDashboard ?? false;
    const sendEmail = requestedEmail ?? (requestedDashboard === undefined);
    if (!postToDashboard && !sendEmail) {
      return apiError('INVALID_REQUEST', 'Choose email or the student dashboard.', 400);
    }

    const serviceClient = getServiceRoleSupabaseClient();
    const { recipients, skipped } = sendEmail
      ? await resolveRecipients(serviceClient, { coachId, audience })
      : { recipients: [], skipped: [] };

    // Build skipped-reason summary (no PII — just counts by reason)
    const skippedReasons: Record<string, number> = {};
    for (const s of skipped) {
      skippedReasons[s.reason] = (skippedReasons[s.reason] ?? 0) + 1;
    }

    // ----- Dry run: return counts without persisting anything -----
    if (dryRun) {
      return NextResponse.json(success({
        recipientCount: recipients.length,
        skippedCount: skipped.length,
        skippedReasons,
      }));
    }

    const bodyHtml = await (postToDashboard ? dashboardMarkdown : marked).parse(markdownBody);
    const publishedAt = postToDashboard ? new Date().toISOString() : null;
    // ----- Insert campaign row -----
    const { data: campaign, error: campaignError } = await serviceClient
      .from('competitor_announcement_campaigns')
      .insert({
        subject,
        body_markdown: markdownBody,
        body_html: bodyHtml,
        created_by: user.id,
        status: sendEmail ? 'pending' : 'sent',
        post_to_dashboard: postToDashboard,
        audience_coach_id: postToDashboard ? coachId ?? null : null,
        published_at: publishedAt,
        completed_at: sendEmail ? null : publishedAt,
      })
      .select('id')
      .single();

    if (campaignError || !campaign) {
      logger.error('[competitor-announcement] Failed to create campaign');
      return apiError("INTERNAL_ERROR", "Failed to create campaign", 500);
    }

    const campaignId = campaign.id;
    const publishedWithoutConfirmedEmail = () => NextResponse.json(success({
      campaignId, recipientCount: 0, skippedCount: skipped.length, skippedReasons,
      postedToDashboard: true, emailQueued: false,
    }));

    if (!sendEmail) return publishedWithoutConfirmedEmail();

    // ----- Insert recipient rows -----
    const recipientRows = recipients.map((r) => ({
      campaign_id: campaignId,
      competitor_id: r.competitorId,
      email: r.email,
      status: 'queued',
    }));

    if (recipientRows.length > 0) {
      const { error: recipientError } = await serviceClient
        .from('competitor_announcement_recipients')
        .insert(recipientRows);

      if (recipientError) {
        logger.error('[competitor-announcement] Failed to insert recipients');
        // Mark campaign as failed since we couldn't persist recipients
        await serviceClient
          .from('competitor_announcement_campaigns')
          .update({ status: 'failed' })
          .eq('id', campaignId);
        if (postToDashboard) return publishedWithoutConfirmedEmail();
        return apiError("INTERNAL_ERROR", "Failed to insert recipients", 500);
      }
    }

    // ----- Enqueue dispatch job -----
    try {
      await enqueueJob({
        taskType: 'competitor_announcement_dispatch',
        payload: { campaignId },
      });
    } catch (caught) {
      if (!postToDashboard) throw caught;
      logger.error('[competitor-announcement] Email dispatch queueing could not be confirmed');
      return publishedWithoutConfirmedEmail();
    }

    logger.info('[competitor-announcement] Campaign created');

    return NextResponse.json(success({
      campaignId,
      recipientCount: recipients.length,
      skippedCount: skipped.length,
      skippedReasons,
      ...(postToDashboard && { postedToDashboard: true, emailQueued: true }),
    }));
  } catch (error: any) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('[competitor-announcement] Unexpected error');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
