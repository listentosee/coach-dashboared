import * as Sentry from '@sentry/nextjs';
import { getJobHandler } from '@/lib/jobs/handlers';
import { handleClaimedFilloutSurveyEnrichment } from '@/lib/jobs/handlers/fillout-survey-enrichment';
import { handleClaimedCompetitorOnboarding } from '@/lib/jobs/handlers/profile-update-onboarding';
import { handleClaimedZohoAgreementCompletion } from '@/lib/jobs/handlers/zoho-agreement-completion';
import { claimJobs, markJobFailed, markJobSucceeded, pruneSucceededJob } from '@/lib/jobs/queue';
import type { JobRecord, JobResult } from '@/lib/jobs/types';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';
import { logger } from '@/lib/logging/safe-logger';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { refreshOnboardedCompetitor } from '@/lib/integrations/game-platform/service';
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

async function processJob(job: JobRecord, worker: Awaited<ReturnType<typeof createScopedServerClient>>) {
  let result: JobResult | void;
  try {
    // Scoped handler RPCs use the same admitted identity as the queue.
    const legacyClient = () => getServiceRoleSupabaseClient();
    if (job.taskType === 'zoho_complete_agreement') {
      result = await handleClaimedZohoAgreementCompletion(job, worker);
    } else if (job.taskType === 'fillout_enrich_survey') {
      result = await handleClaimedFilloutSurveyEnrichment(job, worker);
    } else if (job.taskType === 'game_platform_onboard_competitors'
      && job.payload && typeof job.payload === 'object' && 'source' in job.payload
      && (job.payload.source === 'profile_update' || job.payload.source === 'agreement_completed')) {
      result = await handleClaimedCompetitorOnboarding(job, worker, ({ competitorId, client }) =>
        refreshOnboardedCompetitor({ competitorId, client, supabase: legacyClient(), dryRun: false }));
    } else {
      const handler = getJobHandler(job.taskType);
      result = await handler(job as JobRecord<typeof job.taskType>, { supabase: legacyClient(), workload: worker, logger: console });
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return markJobFailed({
        jobId: job.id, attempts: job.attempts, error: 'Credential unavailable', retryInMs: 60_000, client: worker,
      });
    }
    logger.error('Job handler failed', { taskType: job.taskType });
    Sentry.captureMessage('Job handler failed', { level: 'error', tags: { taskType: job.taskType } });
    return markJobFailed({ jobId: job.id, attempts: job.attempts, error: 'Job handler failed', client: worker });
  }

  if (result?.status === 'failed') {
    if (result.retryInMs === undefined) {
      Sentry.captureMessage('Job permanently failed', { level: 'error', tags: { taskType: job.taskType } });
    }
    return markJobFailed({
      jobId: job.id,
      attempts: job.attempts,
      error: result.error,
      retryInMs: result.retryInMs,
      client: worker,
    });
  }

  const updatedJob = await markJobSucceeded({
    jobId: job.id, attempts: job.attempts, output: result?.output, client: worker,
  });
  if (updatedJob.status === 'succeeded') await pruneSucceededJob(job.id, worker);
  return updatedJob;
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
  const limit = typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit >= 1
    ? Math.min(Math.floor(options.limit), 10)
    : 5;
  const supabase = await createScopedServerClient('coach_app');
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

    if (error) throw error;
    if (typeof settings?.processing_enabled !== 'boolean') {
      logger.error(settings ? 'Job queue pause state is malformed' : 'Job queue pause state row is missing');
      return unavailable;
    }
    processingEnabled = settings.processing_enabled;
  } catch (error) {
    logPauseReadError(error);
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      throw Object.assign(new Error('Worker queue settings access denied'), { code: '42501' });
    }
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
    const updatedJob = await processJob(job, supabase);
    results.push({
      id: updatedJob.id,
      status: updatedJob.status,
      attempts: updatedJob.attempts,
      lastError: updatedJob.lastError ?? null,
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
