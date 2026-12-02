import { CredentialUnavailableError } from '@/lib/secrets/errors';
import type { JobHandler } from '../types';
import { enqueueJobContinuation } from '../queue';

/**
 * Queues image generation for selected teams, or for teams without an image
 * when no selection was supplied. Skips teams with pending candidates.
 */
export const handleTeamImageBulkGenerate: JobHandler<'team_image_bulk_generate'> = async (
  job,
  { supabase, logger },
) => {
  const log = logger ?? console;
  const { teamIds } = job.payload;

  const teamQuery = supabase.from('teams').select('id');
  const { data: teams, error } = await (teamIds?.length
    ? teamQuery.in('id', teamIds)
    : teamQuery.is('image_url', null));
  if (error) {
    return { status: 'failed', error: 'Failed to load teams for image generation' };
  }

  if (!teams?.length) {
    return { status: 'succeeded', output: { enqueued: 0, message: 'no eligible teams' } };
  }

  const teamIdList = teams.map((team: { id: string }) => team.id);
  const { data: existingPending, error: pendingError } = await supabase
    .from('team_image_candidates')
    .select('team_id')
    .in('team_id', teamIdList)
    .eq('status', 'pending');
  if (pendingError) {
    return { status: 'failed', error: 'Failed to check pending team image candidates' };
  }

  const skip = new Set((existingPending ?? []).map((candidate: { team_id: string }) => candidate.team_id));
  const toEnqueue = teamIdList.filter(id => !skip.has(id));
  const parent = { id: job.id, attempts: job.attempts };
  const totalEligible = teamIdList.length;
  let skipped = skip.size;
  let enqueued = 0;

  for (const teamId of toEnqueue) {
    try {
      const continuation = await enqueueJobContinuation(parent, teamId);
      if (continuation) enqueued++;
      else skipped++;
    } catch (error) {
      log.warn('[team-image-bulk-generate] continuation failed', { enqueued, skipped, totalEligible });
      const failure = { status: 'failed', error: 'Failed to enqueue team image generation' } as const;
      return error instanceof CredentialUnavailableError ? { ...failure, retryInMs: 60_000 } : failure;
    }
  }

  return { status: 'succeeded', output: { enqueued, skipped, totalEligible } };
};
