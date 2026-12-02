import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { enqueueAdminJob } from '@/lib/jobs/queue';
import { z } from 'zod';

const requestBody = z.object({
  dryRun: z.boolean().nullish(),
  coachId: z.string().uuid().nullish(),
  batchSize: z.number().int().nullish(),
  forceAll: z.boolean().nullish(),
});

export async function POST(request: Request) {
  const supabase = createServerClient();

  // Check authentication
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Check admin status
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
  }

  const parsed = requestBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid job options' }, { status: 400 });
  }

  try {
    const job = await enqueueAdminJob(user.id, {
      taskType: 'game_platform_totals_sweep',
      dryRun: parsed.data.dryRun ?? false,
      coachId: parsed.data.coachId ?? null,
      batchSize: parsed.data.batchSize ?? 100,
      forceAll: parsed.data.forceAll ?? false,
    });

    return NextResponse.json({
      success: true,
      jobId: job.id,
      message: 'Totals sweep job enqueued successfully',
    });
  } catch {
    console.error('Admin job enqueue failed');
    return NextResponse.json({ error: 'Job enqueue unavailable' }, { status: 503 });
  }
}

export const runtime = 'nodejs';
