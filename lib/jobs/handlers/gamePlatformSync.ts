import { syncAllCompetitorGameStats } from '@/lib/integrations/game-platform/service';
import { enqueueJob } from '@/lib/jobs/queue';
import type { JobHandler, JobPayloadMap } from '../types';

export const handleGamePlatformSync: JobHandler<'game_platform_sync'> = async (job, { supabase, logger }) => {
  const payload: JobPayloadMap['game_platform_sync'] = job.payload ?? {};

  const competitors = await syncAllCompetitorGameStats({
    supabase,
    dryRun: payload.dryRun ?? false,
    coachId: payload.coachId ?? null,
    forceFullSync: payload.forceFullSync ?? false,
    batchSize: payload.batchSize,
    cursor: payload.cursor ?? null,
    allowWrap: job.isRecurring,
  });
  const nextPayload = { ...payload, cursor: competitors.nextCursor };

  if (job.isRecurring) {
    // The next run repeats this batch if the cursor is lost; every write can be repeated.
    const { error } = await supabase.from('job_queue').update({ payload: nextPayload }).eq('id', job.id);
    if (error) logger?.warn?.('Failed to save the score sync cursor', { jobId: job.id });
  } else if (competitors.remaining) {
    await enqueueJob({ taskType: 'game_platform_sync', payload: nextPayload, client: supabase });
  }

  return { status: 'succeeded', output: { competitors } };
};
