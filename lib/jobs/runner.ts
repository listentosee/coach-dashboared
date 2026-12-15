import * as Sentry from '@sentry/nextjs';
import { getJobHandler } from '@/lib/jobs/handlers';
import { claimJobs, markJobFailed, markJobSucceeded } from '@/lib/jobs/queue';
import type { JobRecord, JobResult } from '@/lib/jobs/types';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';
import { logger } from '@/lib/logging/safe-logger';
import { CredentialUnavailableError } from '@/lib/secrets/errors';

interface RunJobsOptions {
  limit?: number;
  // Retained for the existing manual worker caller. A pause always takes precedence.
  force?: boolean;
}

interface RunJobsResult {
  status: 'ok' | 'paused';
  processed: number;
  succeeded?: number;
  failed?: number;
  message?: string;
  results?: Array<{
    id: string;
    status: string;
    attempts: number;
    lastError: string | null;
  }>;
}

async function processJob(job: JobRecord) {
  const supabase = getServiceRoleSupabaseClient();

  try {
    // Inside the try: one job of a removed type must not stop the rest of the batch.
    const handler = getJobHandler(job.taskType);
    const result = (await handler(job, { supabase, logger: console })) as JobResult | void;
    if (result && result.status === 'failed') {
      console.warn('[job-runner] handler reported failure', {
        jobId: job.id,
        taskType: job.taskType,
        error: result.error,
        retryInMs: result.retryInMs,
      });
      if (result.retryInMs === undefined) {
        Sentry.captureMessage('Job permanently failed', {
          level: 'error',
          tags: { jobId: job.id, taskType: job.taskType },
          extra: { error: result.error, attempts: job.attempts, maxAttempts: job.maxAttempts },
        });
      }
      return await markJobFailed({
        jobId: job.id,
        error: result.error,
        retryInMs: result.retryInMs,
        client: supabase,
      });
    }

    const updatedJob = await markJobSucceeded({
      jobId: job.id,
      output: result?.output,
      client: supabase,
    });

    // Auto-delete non-recurring jobs after success (recurring jobs return as 'pending')
    if (updatedJob.status === 'succeeded') {
      await supabase.from('job_queue').delete().eq('id', job.id);
    }

    return updatedJob;
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return markJobFailed({ jobId: job.id, error: 'Credential unavailable', retryInMs: 60_000, client: supabase });
    }
    console.error('[job-runner] job failed unexpectedly', {
      jobId: job.id,
      error,
    });
    Sentry.captureException(error, {
      tags: { jobId: job.id, taskType: job.taskType },
      extra: { attempts: job.attempts, maxAttempts: job.maxAttempts },
    });

    return await markJobFailed({
      jobId: job.id,
      error: error instanceof Error ? error.message : String(error),
      retryInMs: undefined,
      client: supabase,
    });
  }
}

function logPauseReadError(error: unknown) {
  const { name, code } = typeof error === 'object' && error !== null
    ? error as { name?: unknown; code?: unknown }
    : {};
  const errorName = typeof name === 'string' && /^(?:[A-Za-z][A-Za-z0-9_]{0,40})?(?:Error|Exception)$/.test(name)
    ? name
    : 'Error';
  const errorCode = typeof code === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code)
    ? code
    : null;
  logger.error('Job queue pause state read failed', errorCode ? { errorName, errorCode } : { errorName });
}

export async function runJobs(options: RunJobsOptions = {}): Promise<RunJobsResult> {
  const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 10) : 5;
  const supabase = getServiceRoleSupabaseClient();
  const unavailable: RunJobsResult = {
    status: 'paused',
    processed: 0,
    message: 'Job processing state is unavailable.',
  };

  let processingEnabled: boolean;
  try {
    const { data: settings, error } = await supabase
      .from('job_queue_settings')
      .select('processing_enabled, paused_reason')
      .eq('id', 1)
      .maybeSingle();

    if (error) {
      logPauseReadError(error);
      return unavailable;
    }
    if (typeof settings?.processing_enabled !== 'boolean') {
      logger.error(settings ? 'Job queue pause state is malformed' : 'Job queue pause state row is missing');
      return unavailable;
    }
    processingEnabled = settings.processing_enabled;
  } catch (error) {
    logPauseReadError(error);
    return unavailable;
  }

  if (!processingEnabled) {
    return {
      status: 'paused',
      processed: 0,
      message: 'Job processing is paused by an administrator.',
    };
  }

  const jobs = await claimJobs({ limit, client: supabase });

  if (jobs.length === 0) {
    return { status: 'ok', processed: 0, message: 'no jobs available' };
  }

  const results = [] as Array<{ id: string; status: string; attempts: number; lastError: string | null }>;
  for (const job of jobs) {
    const updatedJob = await processJob(job);
    results.push({
      id: updatedJob.id,
      status: updatedJob.status,
      attempts: updatedJob.attempts,
      lastError: updatedJob.last_error ?? null,
    });
  }

  const succeeded = results.filter((r) => r.lastError === null).length;
  const failed = results.length - succeeded;

  return {
    status: 'ok',
    processed: results.length,
    succeeded,
    failed,
    results,
  };
}
