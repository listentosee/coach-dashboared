import { apiHandler } from '@/lib/api/handler';
import { success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { enqueueJob } from '@/lib/jobs/queue';

export const POST = apiHandler(async () => {
  const supabase = createServerClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError('NOT_AUTHENTICATED');

  if (!(await isUserAdmin(supabase, user.id))) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  const job = await enqueueJob({
    taskType: 'team_image_bulk_generate',
    payload: { requestedBy: user.id },
  });

  return NextResponse.json(success({ jobId: job.id, status: job.status }));
});
