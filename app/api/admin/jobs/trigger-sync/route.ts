import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { enqueueJob } from '@/lib/jobs/queue';
import type { JobPayloadMap } from '@/lib/jobs/types';

const jobRequestSchema = z.object({
  dryRun: z.boolean().nullish(),
  coachId: z.string().uuid().nullish(),
});

export const POST = apiHandler(async (request: Request) => {
  const supabase = createServerClient();

  // Check authentication
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  // Check admin status
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  try {
    const body = jobRequestSchema.parse(await request.json().catch(() => null));
    const payload: JobPayloadMap['game_platform_sync'] = {
      dryRun: body.dryRun ?? false,
      coachId: body.coachId ?? null,
    };

    const job = await enqueueJob({
      taskType: 'game_platform_sync',
      payload,
      runAt: new Date(), // Run immediately
    });

    return NextResponse.json(success({
      success: true,
      jobId: job.id,
      message: 'Incremental sync job enqueued successfully',
    }));
  } catch (error) {
    if (error instanceof ZodError) throw error;
    logger.error('Failed to enqueue sync job:');
    return apiError('INTERNAL_ERROR', "Failed to enqueue job", 500);
  }
});

export const runtime = 'nodejs';
