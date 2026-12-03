import { NextRequest, NextResponse } from 'next/server';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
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
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
    }
    throw error;
  }

  const workerRunId = await tryCreateWorkerRun({
    startedAt,
    method: req.method,
    userAgent: req.headers.get('user-agent'),
  });

  const body = req.method === 'POST'
    ? (await req.json().catch(() => ({}))) as RunRequestBody
    : {};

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

    return NextResponse.json(result);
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
    return NextResponse.json({ error: 'Job runner failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleRequest(request);
}

export async function POST(request: NextRequest) {
  return handleRequest(request);
}

export const runtime = 'nodejs';
