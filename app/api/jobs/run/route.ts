import { handleSchedule } from '@vercel/schedules';
import { rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import * as Sentry from '@sentry/nextjs';
import { logger } from '@/lib/logging/safe-logger';
import { runJobs } from '@/lib/jobs/runner';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';

interface RunRequestBody {
  limit?: number;
}

async function tryCreateWorkerRun(params: {
  startedAt: Date;
  method: string;
  userAgent: string | null;
}) {
  try {
    const supabase = getServiceRoleSupabaseClient();
    const { data } = await supabase
      .from('job_worker_runs')
      .insert({
        source: 'vercel_cron_secret',
        started_at: params.startedAt.toISOString(),
        http_method: params.method,
        user_agent: params.userAgent ? params.userAgent.slice(0, 500) : null,
      })
      .select('id')
      .single();

    return data?.id ?? null;
  } catch {
    return null;
  }
}

async function tryFinalizeWorkerRun(runId: string | null, updates: Record<string, unknown>) {
  if (!runId) return;
  try {
    const supabase = getServiceRoleSupabaseClient();
    await supabase.from('job_worker_runs').update(updates).eq('id', runId);
  } catch {
    // Best-effort only.
  }
}

export const POST = handleSchedule(async (_metadata, req) => {
  const startedAt = new Date();
  if (rejectInvalidJsonRequest(req)) throw new Error('Invalid scheduled request');

  const workerRunId = await tryCreateWorkerRun({
    startedAt,
    method: req.method,
    userAgent: req.headers.get('user-agent'),
  });

  const body = await req.json().catch(() => ({})) as RunRequestBody;

  try {
    const result = await runJobs({ limit: body.limit });

    await tryFinalizeWorkerRun(workerRunId, {
      completed_at: new Date().toISOString(),
      status: result.status,
      processed: result.processed,
      succeeded: result.succeeded ?? null,
      failed: result.failed ?? null,
      message: result.message ?? null,
      results: result.results ?? null,
    });

  } catch (error) {
    const { name, code } = typeof error === 'object' && error !== null
      ? error as { name?: unknown; code?: unknown }
      : {};
    const errorName = typeof name === 'string' && /^(?:[A-Za-z][A-Za-z0-9_]{0,40})?(?:Error|Exception)$/.test(name)
      ? name
      : 'Error';
    const errorCode = typeof code === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code)
      ? code
      : null;
    const diagnostics = errorCode ? { errorName, errorCode } : { errorName };
    await tryFinalizeWorkerRun(workerRunId, {
      completed_at: new Date().toISOString(),
      status: 'error',
      processed: 0,
      succeeded: null,
      failed: null,
      error_message: errorCode ? errorName + ' (' + errorCode + ')' : errorName,
    });
    logger.error('Scheduled job runner failed', diagnostics);
    Sentry.captureMessage('Scheduled job runner failed', { level: 'error', tags: diagnostics });
    throw new Error('Job runner failed');
  }
});

export const runtime = 'nodejs';
