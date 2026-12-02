import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logger } from '@/lib/logging/safe-logger';
import { z } from 'zod';

const draftIdSchema = z.string().uuid();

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

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (profileError || profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const errorMessage = 'Failed to delete draft';
    if (!draftIdSchema.safeParse(id).success) {
      return NextResponse.json({ error: errorMessage }, { status: 500 });
    }

    try {
      const scoped = await createScopedServerClient('coach_admin');
      const { data, error } = await scoped.rpc('announcement_admin_delete_draft', {
        p_actor: user.id,
        p_draft_id: id,
      });
      if (error || data !== true) throw new Error(errorMessage);

      return NextResponse.json({ success: true });
    } catch {
      logger.error(errorMessage);
      return NextResponse.json({ error: errorMessage }, { status: 500 });
    }
  } catch {
    logger.error('Announcement draft deletion failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
