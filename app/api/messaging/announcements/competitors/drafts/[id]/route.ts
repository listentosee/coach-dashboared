import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logger } from '@/lib/logging/safe-logger';
import { z } from 'zod';

const draftIdSchema = z.string().uuid();

function getServiceClient() {
  return getServiceRoleSupabaseClient();
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (!draftIdSchema.safeParse(id).success) {
      return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
    }

    const { data: draft, error } = await supabase
      .from('competitor_announcement_campaigns')
      .select('id, subject, body_markdown')
      .eq('id', id)
      .eq('status', 'draft')
      .maybeSingle();

    if (error) {
      logger.error('Announcement draft detail query failed');
      return NextResponse.json({ error: 'Failed to load draft' }, { status: 500 });
    }
    if (!draft) {
      return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
    }

    return NextResponse.json({ draft });
  } catch {
    logger.error('Announcement draft detail failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {

    const { id } = await params;

    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const serviceClient = getServiceClient();
    if (!serviceClient) {
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const { error } = await serviceClient
      .from('competitor_announcement_campaigns')
      .delete()
      .eq('id', id)
      .eq('status', 'draft');

    if (error) {
      console.error('[competitor-announcement-drafts] Failed to delete draft', error.message);
      return NextResponse.json({ error: 'Failed to delete draft' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('[competitor-announcement-drafts] Unexpected error', error?.message);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
