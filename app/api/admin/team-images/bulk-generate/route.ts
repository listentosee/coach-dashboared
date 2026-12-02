import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { enqueueAdminJob } from '@/lib/jobs/queue';

export async function POST() {
  const supabase = createServerClient();

  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  if (!(await isUserAdmin(supabase, user.id))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const job = await enqueueAdminJob(user.id, { taskType: 'team_image_bulk_generate' });
    return NextResponse.json({ jobId: job.id, status: job.status });
  } catch {
    console.error('Admin team image enqueue failed');
    return NextResponse.json({ error: 'Job enqueue unavailable' }, { status: 503 });
  }
}
