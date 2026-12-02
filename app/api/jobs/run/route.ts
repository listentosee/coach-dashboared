import { NextRequest, NextResponse } from 'next/server';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import * as Sentry from '@sentry/nextjs';
import { logger } from '@/lib/logging/safe-logger';
import { runJobs } from '@/lib/jobs/runner';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';

interface RunRequestBody {
  limit?: number;
}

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
  logger.error('Scheduled worker telemetry finalization failed');
  return false;
}

async function handleRequest(req: NextRequest) {
  const startedAt = new Date();
  const invalid = rejectInvalidJsonRequest(req);
  if (invalid) return invalid;

  const authorization = req.headers.get('authorization');
  const presented = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : null;
  if (!isBoundedProof(presented)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const expected = await readCredential('jobCronVerify', 'coach_ingress');
    if (!matchesProof(presented, expected)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  } catch (error) {
    if (!(error instanceof CredentialUnavailableError)) logger.error('Scheduled worker authorization failed');
    return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
  }

  const body = req.method === 'POST'
    ? (await req.json().catch(() => ({}))) as RunRequestBody
    : {};
  let client: WorkerTelemetryClient;
  let workerRunId: string;
  try {
    client = await createScopedServerClient('coach_app');
    const { data, error } = await client.from('job_worker_runs')
      .insert({
        source: 'vercel_cron_secret',
        started_at: startedAt.toISOString(),
        http_method: req.method,
        user_agent: req.headers.get('user-agent')?.slice(0, 500) ?? null,
      })
      .select('id')
      .single();
    if (error || !data?.id) throw new Error('Worker run insert was not confirmed');
    workerRunId = data.id;
  } catch {
    logger.error('Scheduled worker telemetry initialization failed');
    return NextResponse.json({ error: 'Worker unavailable' }, { status: 503 });
  }

  let result: Awaited<ReturnType<typeof runJobs>>;
  try {
    result = await runJobs({ limit: body?.limit });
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
    await finalizeWorkerRun(client, workerRunId, {
      completed_at: new Date().toISOString(),
      status: 'error',
      processed: 0,
      succeeded: null,
      failed: null,
      error_message: errorCode ? errorName + ' (' + errorCode + ')' : errorName,
    });
    logger.error('Scheduled job runner failed', diagnostics);
    Sentry.captureMessage('Scheduled job runner failed', { level: 'error', tags: diagnostics });
    return NextResponse.json({ error: 'Job runner failed' }, { status: 500 });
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

  return NextResponse.json({ ...result, results });
}

export async function GET(request: NextRequest) {
  return handleRequest(request);
}

export async function POST(request: NextRequest) {
  return handleRequest(request);
}

export const runtime = 'nodejs';
