import { NextResponse } from 'next/server';
import { logger } from '@/lib/logging/safe-logger';
import { createServerClient } from '@/lib/supabase/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { runJobs } from '@/lib/jobs/runner';

type WorkerTelemetryClient = Awaited<ReturnType<typeof createScopedServerClient>>;

async function finalizeWorkerRun(
  client: WorkerTelemetryClient,
  workerRunId: string,
  updates: Record<string, unknown>,
) {
  try {
    const { data, error } = await client.from('job_worker_runs')
      .update(updates).eq('id', workerRunId).select('id').single();
    if (!error && data?.id === workerRunId) return true;
  } catch {
    // The status below covers both a rejected and an unconfirmed write.
  }
  logger.error('Manual worker telemetry finalization failed');
  return false;
}

export async function POST() {
  try {
    const session = createServerClient();
    const { data: { user }, error: userError } = await session.auth.getUser();
    if (userError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { data: profile, error: profileError } = await session
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (profileError || profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }
  } catch {
    logger.error('Manual worker authorization unavailable');
    return NextResponse.json({ error: 'Worker unavailable' }, { status: 503 });
  }

  let client: WorkerTelemetryClient;
  let workerRunId: string;
  try {
    client = await createScopedServerClient('coach_admin');
    const { data, error } = await client.from('job_worker_runs')
      .insert({
        source: 'admin_manual',
        started_at: new Date().toISOString(),
        http_method: 'POST',
        user_agent: 'admin-tools/run-worker',
      })
      .select('id')
      .single();
    if (error || !data?.id) throw new Error('Worker run insert was not confirmed');
    workerRunId = data.id;
  } catch {
    logger.error('Manual worker telemetry initialization failed');
    return NextResponse.json({ error: 'Worker unavailable' }, { status: 503 });
  }

  let result: Awaited<ReturnType<typeof runJobs>>;
  try {
    result = await runJobs({ limit: 5, force: false });
  } catch {
    logger.error('Failed to run worker');
    await finalizeWorkerRun(client, workerRunId, {
      completed_at: new Date().toISOString(),
      status: 'error',
      processed: 0,
      succeeded: null,
      failed: null,
      error_message: 'Failed to run worker',
    });
    return NextResponse.json({ error: 'Failed to run worker' }, { status: 500 });
  }

  const results = result.results?.map(({ id, status, attempts, lastError }) => ({
    id, status, attempts, lastError: lastError === null ? null : 'Job failed',
  }));
  const recorded = await finalizeWorkerRun(client, workerRunId, {
    completed_at: new Date().toISOString(),
    status: result.status,
    processed: result.processed,
    succeeded: result.succeeded ?? null,
    failed: result.failed ?? null,
    message: result.message ?? null,
    results: results ?? null,
  });
  if (!recorded) {
    return NextResponse.json({ error: 'Worker finished, but its status could not be recorded.' }, { status: 503 });
  }

  return NextResponse.json({
    success: true,
    message: result.message || 'Worker executed successfully',
    processed: result.processed,
    succeeded: result.succeeded,
    failed: result.failed,
  });
}

export const runtime = 'nodejs';
