import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { marked } from 'marked';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logger } from '@/lib/logging/safe-logger';

marked.use({ gfm: true, breaks: true });

const saveBodySchema = z.object({
  id: z.string().uuid().optional(),
  subject: z.string().min(1, 'Subject is required'),
  body: z.string().min(1, 'Body is required'),
  audience: z.enum(['competitors', 'coaches']).default('competitors'),
  postToInbox: z.boolean().default(false),
  sendEmail: z.boolean().optional(),
  // Null means all enabled coaches; an unfinished pick may be empty. The send route requires at least one.
  coachIds: z.array(z.string().uuid()).nullish(),
}).refine((value) => value.audience === 'coaches' || (!value.postToInbox && !value.coachIds && value.sendEmail === undefined), {
  message: 'Coach fields need the coaches audience',
});

export const GET = apiHandler(async () => {
  try {
    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError("INSUFFICIENT_ROLE");
    }

    const { data: drafts, error } = await supabase
      .from('competitor_announcement_campaigns')
      .select('id, subject, body_markdown, created_at, audience, post_to_inbox, send_email, coach_recipient_ids')
      .eq('status', 'draft')
      .order('created_at', { ascending: false });

    if (error) {
      logger.error('Announcement draft list query failed');
      return apiError("INTERNAL_ERROR", "Failed to list drafts", 500);
    }

    return NextResponse.json(success({ drafts: drafts ?? [] }));
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    logger.error('Announcement draft listing failed');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});

export const POST = apiHandler(async (req: NextRequest) => {
  try {

    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError("INSUFFICIENT_ROLE");
    }

    const rawBody = await req.json();
    const { id, subject, body: markdownBody, audience, postToInbox, sendEmail, coachIds } = saveBodySchema.parse(rawBody);
    const bodyHtml = await marked.parse(markdownBody);
    const content = {
      subject, body_markdown: markdownBody, body_html: bodyHtml,
      audience, post_to_inbox: postToInbox, coach_recipient_ids: coachIds ?? null,
      send_email: audience === 'coaches' ? sendEmail ?? true : null,
    };

    const serviceClient = getServiceRoleSupabaseClient();

    if (id) {
      const { data: draft, error } = await serviceClient
        .from('competitor_announcement_campaigns')
        .update(content)
        .eq('id', id)
        .eq('status', 'draft')
        .select('id, subject')
        .single();

      if (error || !draft) {
        logger.error('[competitor-announcement-drafts] Failed to update draft');
        return apiError("INTERNAL_ERROR", "Failed to update draft", 500);
      }

      return NextResponse.json(success({ draft }));
    }

    const { data: draft, error } = await serviceClient
      .from('competitor_announcement_campaigns')
      .insert({
        ...content,
        created_by: user.id,
        status: 'draft',
      })
      .select('id, subject')
      .single();

    if (error || !draft) {
      logger.error('[competitor-announcement-drafts] Failed to create draft');
      return apiError("INTERNAL_ERROR", "Failed to create draft", 500);
    }

    return NextResponse.json(success({ draft }));
  } catch (error: any) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('[competitor-announcement-drafts] Unexpected error');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
