import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

async function requireAdmin() {
  const supabase = createServerClient();

  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return { supabase, authorized: false } as const;

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') return { supabase, authorized: false } as const;

  return { supabase, authorized: true } as const;
}

export async function POST(request: NextRequest) {
  const { supabase, authorized } = await requireAdmin();
  if (!authorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => null) as { enabled?: boolean; reason?: string | null } | null;
  if (!body || typeof body.enabled !== 'boolean') {
    return NextResponse.json({ error: 'Missing enabled flag' }, { status: 400 });
  }

  try {
    const { data, error } = await supabase
      .from('job_queue_settings')
      .update({
        processing_enabled: body.enabled,
        paused_reason: body.enabled ? null : (body.reason ?? 'Paused via admin console.'),
      })
      .eq('id', 1)
      .select('processing_enabled, paused_reason, updated_at')
      .single();

    if (error || !data) {
      return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 });
    }

    return NextResponse.json({
      processingEnabled: data.processing_enabled,
      pausedReason: data.paused_reason,
      updatedAt: data.updated_at,
    });
  } catch {
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 });
  }
}
