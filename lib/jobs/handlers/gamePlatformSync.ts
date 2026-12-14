import type { JobHandler, JobPayloadMap } from '../types';
import { syncAllCompetitorGameStats } from '@/lib/integrations/game-platform/service';

export const handleGamePlatformSync: JobHandler<'game_platform_sync'> = async (job, { supabase, logger }) => {
  const payload: JobPayloadMap['game_platform_sync'] = job.payload ?? {};
  const useWave = typeof payload.batchSize === 'number';

  const competitors = await syncAllCompetitorGameStats({
    supabase,
    dryRun: payload.dryRun ?? false,
    coachId: payload.coachId ?? null,
    forceFullSync: payload.forceFullSync ?? false,
    batchSize: payload.batchSize,
    cursor: payload.cursor ?? null,
    wave: useWave,
    logger: logger ?? console,
  });

  if (useWave) {
    try {
      await supabase
        .from('job_queue')
        .update({ payload: { ...payload, cursor: competitors.nextCursor ?? null } })
        .eq('id', job.id);
    } catch {
      logger?.warn?.('Failed to update wave sync cursor', { jobId: job.id });
    }
  }

  return { status: 'succeeded', output: { competitors } };
};
