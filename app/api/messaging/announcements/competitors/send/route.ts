import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { marked } from 'marked';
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
});

// ---------------------------------------------------------------------------
// Configure marked for GFM (GitHub Flavored Markdown)
// ---------------------------------------------------------------------------

marked.use({ gfm: true, breaks: true });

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
    const { subject, body: markdownBody, dryRun, coachId, audience } = requestBodySchema.parse(rawBody);

    // ----- Convert markdown to HTML -----
    const bodyHtml = await marked.parse(markdownBody);

    // ----- Service role client (reads across all coaches' competitors) -----
    const serviceClient = getServiceRoleSupabaseClient();

    // ----- Resolve recipients -----
    const { recipients, skipped } = await resolveRecipients(serviceClient, { coachId, audience });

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

    // ----- Insert campaign row -----
    const { data: campaign, error: campaignError } = await serviceClient
      .from('competitor_announcement_campaigns')
      .insert({
        subject,
        body_markdown: markdownBody,
        body_html: bodyHtml,
        created_by: user.id,
        status: 'pending',
      })
      .select('id')
      .single();

    if (campaignError || !campaign) {
      logger.error('[competitor-announcement] Failed to create campaign');
      return apiError("INTERNAL_ERROR", "Failed to create campaign", 500);
    }

    const campaignId = campaign.id;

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
        return apiError("INTERNAL_ERROR", "Failed to insert recipients", 500);
      }
    }

    // ----- Enqueue dispatch job -----
    await enqueueJob({
      taskType: 'competitor_announcement_dispatch',
      payload: { campaignId },
    });

    logger.info('[competitor-announcement] Campaign created');

    return NextResponse.json(success({
      campaignId,
      recipientCount: recipients.length,
      skippedCount: skipped.length,
      skippedReasons,
    }));
  } catch (error: any) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('[competitor-announcement] Unexpected error');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
