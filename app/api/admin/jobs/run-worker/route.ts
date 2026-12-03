import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { runJobs } from '@/lib/jobs/runner';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';

export const POST = apiHandler(async () => {
  const supabase = createServerClient();

  // Check authentication and admin role
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  const startedAt = new Date();
  let workerRunId: string | null = null;
  let service: ReturnType<typeof getServiceRoleSupabaseClient> | undefined;

  try {
    try {
      service = getServiceRoleSupabaseClient();
    } catch (error) {
      logger.error('[run-worker] service role client unavailable');
      return apiError('INTERNAL_ERROR', "Worker unavailable", 500);
    }

    // Best-effort: record this invocation for diagnostics.
    try {
      const { data } = await service
        .from('job_worker_runs')
        .insert({
          source: 'admin_manual',
          started_at: startedAt.toISOString(),
          http_method: 'POST',
          user_agent: 'admin-tools/run-worker',
        })
        .select('id')
        .single();

      workerRunId = data?.id ?? null;
    } catch {
      workerRunId = null;
    }

    // Call the worker function directly
    const result = await runJobs({ limit: 5, force: false });

    if (workerRunId) {
      try {
        await service
          .from('job_worker_runs')
          .update({
            completed_at: new Date().toISOString(),
            status: result.status,
            processed: result.processed,
            succeeded: result.succeeded ?? null,
            failed: result.failed ?? null,
            message: result.message ?? null,
            results: result.results ?? null,
          })
          .eq('id', workerRunId);
      } catch {
        // Best-effort only.
      }
    }

    return NextResponse.json(success({
      success: true,
      message: result.message || 'Worker executed successfully',
      processed: result.processed,
      succeeded: result.succeeded,
      failed: result.failed,
    }));
  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('[run-worker] Failed to execute worker:');

    if (workerRunId && service) {
      try {
        await service
          .from('job_worker_runs')
          .update({
            completed_at: new Date().toISOString(),
            status: 'error',
            processed: 0,
            succeeded: null,
            failed: null,
            error_message: 'Failed to run worker',
          })
          .eq('id', workerRunId);
      } catch {
        // Best-effort only.
      }
    }

    return apiError('INTERNAL_ERROR', "Failed to run worker", 500);
  }
});

export const runtime = 'nodejs';
