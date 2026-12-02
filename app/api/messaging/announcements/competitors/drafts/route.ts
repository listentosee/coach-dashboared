import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { z } from 'zod';
import { marked } from 'marked';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logger } from '@/lib/logging/safe-logger';

marked.use({ gfm: true, breaks: true });

const saveBodySchema = z.object({
  id: z.string().uuid().optional(),
  subject: z.string().min(1, 'Subject is required'),
  body: z.string().min(1, 'Body is required'),
});

const savedDraftSchema = z.object({
  id: z.string().uuid(),
  subject: z.string(),
}).strict();

export async function GET() {
  try {
    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { data: drafts, error } = await supabase
      .from('competitor_announcement_campaigns')
      .select('id, subject, body_markdown, created_at')
      .eq('status', 'draft')
      .order('created_at', { ascending: false });

    if (error) {
      logger.error('Announcement draft list query failed');
      return NextResponse.json({ error: 'Failed to list drafts' }, { status: 500 });
    }

    return NextResponse.json({ drafts: drafts ?? [] });
  } catch {
    logger.error('Announcement draft listing failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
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

    const rawBody = await req.json();
    const parsed = saveBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { id, subject, body: markdownBody } = parsed.data;
    const bodyHtml = await marked.parse(markdownBody);
    const errorMessage = id ? 'Failed to update draft' : 'Failed to create draft';

    try {
      const scoped = await createScopedServerClient('coach_admin');
      const { data, error } = await scoped.rpc('announcement_admin_save_draft', {
        p_actor: user.id,
        p_draft_id: id ?? null,
        p_subject: subject,
        p_body_markdown: markdownBody,
        p_body_html: bodyHtml,
      });
      const draft = savedDraftSchema.safeParse(data);
      if (error || !draft.success) throw new Error(errorMessage);

      return NextResponse.json({ draft: draft.data });
    } catch {
      logger.error(errorMessage);
      return NextResponse.json({ error: errorMessage }, { status: 500 });
    }
  } catch {
    logger.error('Announcement draft save failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
