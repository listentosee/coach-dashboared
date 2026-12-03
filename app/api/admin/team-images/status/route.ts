import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';

/**
 * Summary stats for the admin page header.
 *  - teams_without_image: teams in system with no image_url
 *  - pending_candidates: candidates awaiting review
 *  - in_flight_jobs: team_image_* jobs in pending/running state
 */
export const GET = apiHandler(async () => {
  const supabase = createServerClient();

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  if (!(await isUserAdmin(supabase, user.id))) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  // Teams-without-image excludes empty teams, matching what the UI shows.
  const [memberships, imagelessTeams, pendingCandidates, inFlightJobs] = await Promise.all([
    supabase.from('team_members').select('team_id'),
    supabase.from('teams').select('id').is('image_url', null),
    supabase.from('team_image_candidates').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase
      .from('job_queue')
      .select('id', { count: 'exact', head: true })
      .in('task_type', ['team_image_bulk_generate', 'team_image_generate'])
      .in('status', ['pending', 'running']),
  ]);

  if (memberships.error || imagelessTeams.error || pendingCandidates.error || inFlightJobs.error) {
    return apiError('INTERNAL_ERROR', "Failed to load team image status", 500);
  }

  const populatedSet = new Set((memberships.data ?? []).map((r: { team_id: string }) => r.team_id));
  const teamsNoImage = (imagelessTeams.data ?? []).filter((t: { id: string }) => populatedSet.has(t.id)).length;

  return NextResponse.json(success({
    teams_without_image: teamsNoImage,
    pending_candidates: pendingCandidates.count ?? 0,
    in_flight_jobs: inFlightJobs.count ?? 0,
  }));
});
