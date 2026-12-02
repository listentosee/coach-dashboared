import type { JobHandler, JobPayloadMap } from '../types';
import { sweepPendingTotalsRefresh } from '@/lib/integrations/game-platform/service';
import { enqueueJobContinuation } from '@/lib/jobs/queue';
import { CredentialUnavailableError } from '@/lib/secrets/errors';

export const handleGamePlatformTotalsSweep: JobHandler<'game_platform_totals_sweep'> = async (job, { supabase, logger }) => {
  const payload: JobPayloadMap['game_platform_totals_sweep'] = job.payload ?? {};

  const result = await sweepPendingTotalsRefresh({
    supabase,
    dryRun: payload.dryRun ?? false,
    coachId: payload.coachId ?? null,
    batchSize: payload.batchSize ?? 100,
    forceAll: payload.forceAll ?? false,
    cursor: payload.cursor ?? null,
  });

  if (payload.forceAll && result?.nextCursor) {
    try {
      const continuation = await enqueueJobContinuation(
        { id: job.id, attempts: job.attempts },
        result.nextCursor.id,
      );
      if (!continuation) throw new Error('Missing totals sweep continuation receipt');
    } catch (error) {
      const { total, refreshed, failed } = result;
      const failure = { status: 'failed', error: 'Failed to enqueue next totals sweep batch' } as const;
      (logger ?? console).warn(failure.error, { total, refreshed, failed });
      return error instanceof CredentialUnavailableError ? { ...failure, retryInMs: 60_000 } : failure;
    }
  }

  return { status: 'succeeded', output: result };
};
