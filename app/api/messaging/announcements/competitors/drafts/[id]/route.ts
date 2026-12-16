import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logger } from '@/lib/logging/safe-logger';
import { z } from 'zod';

const draftIdSchema = z.string().uuid();

function getServiceClient() {
  return getServiceRoleSupabaseClient();
}

export const GET = apiHandler(async (
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) => {
  try {
    const { id } = await params;

    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError("INSUFFICIENT_ROLE");
    }

    if (!draftIdSchema.safeParse(id).success) {
      return apiError("NOT_FOUND", "Draft not found", 404);
    }

    const { data: draft, error } = await supabase
      .from('competitor_announcement_campaigns')
      .select('id, subject, body_markdown, audience, post_to_inbox, send_email, coach_recipient_ids')
      .eq('id', id)
      .eq('status', 'draft')
      .maybeSingle();

    if (error) {
      logger.error('Announcement draft detail query failed');
      return apiError("INTERNAL_ERROR", "Failed to load draft", 500);
    }
    if (!draft) {
      return apiError("NOT_FOUND", "Draft not found", 404);
    }

    return NextResponse.json(success({ draft }));
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    logger.error('Announcement draft detail failed');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});

export const DELETE = apiHandler(async (
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) => {
  try {

    const { id } = await params;

    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError("INSUFFICIENT_ROLE");
    }

    const serviceClient = getServiceClient();
    if (!serviceClient) {
      return apiError("INTERNAL_ERROR", "Server configuration error", 500);
    }

    const { error } = await serviceClient
      .from('competitor_announcement_campaigns')
      .delete()
      .eq('id', id)
      .eq('status', 'draft');

    if (error) {
      logger.error('[competitor-announcement-drafts] Failed to delete draft');
      return apiError("INTERNAL_ERROR", "Failed to delete draft", 500);
    }

    return NextResponse.json(success({ success: true }));
  } catch (error: any) {
    if (error instanceof ApiException) throw error;
    logger.error('[competitor-announcement-drafts] Unexpected error');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
