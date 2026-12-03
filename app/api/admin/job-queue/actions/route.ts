import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

const actionSchema = z.object({
  jobId: z.string().uuid(),
  action: z.enum(['retry', 'cancel', 'delete']),
});

async function requireAdmin() {
  const supabase = createServerClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { supabase, authorized: false } as const;
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!profile || profile.role !== 'admin') {
    return { supabase, authorized: false } as const;
  }

  return { supabase, authorized: true } as const;
}

export const POST = apiHandler(async (request: NextRequest) => {
  const { supabase, authorized } = await requireAdmin();
  if (!authorized) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const formData = await request.formData().catch(() => null);

  const { jobId, action } = actionSchema.parse({
    jobId: formData?.get('jobId'),
    action: formData?.get('action'),
  });

  try {
    if (action === 'retry') {
      const { error } = await supabase
        .from('job_queue')
        .update({
          status: 'pending',
          run_at: new Date().toISOString(),
          last_error: null,
          completed_at: null,
        })
        .eq('id', jobId);

      if (error) throw error;
    } else if (action === 'cancel') {
      const { error } = await supabase
        .from('job_queue')
        .update({
          status: 'cancelled',
          completed_at: new Date().toISOString(),
        })
        .eq('id', jobId);

      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('job_queue')
        .delete()
        .eq('id', jobId);

      if (error) throw error;
    }

    return NextResponse.redirect(new URL('/dashboard/admin-tools/jobs', request.url), { status: 303 });
  } catch (error) {
    logger.error('[job-queue-actions] failed');
    return apiError('INTERNAL_ERROR', "Unable to change the job", 500);
  }
});
