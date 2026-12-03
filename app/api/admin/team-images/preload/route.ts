import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';

/**
 * POST /api/admin/team-images/preload
 *
 * Creates one empty pending `team_image_candidates` row for every team that
 * has no image_url and no existing pending candidate. These rows serve as
 * placeholders in the review UI — admin clicks Regen on each to actually
 * generate an image (useful for testing/refining the prompt one team at a time).
 */
export const POST = apiHandler(async () => {
  const supabase = createServerClient();

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  if (!(await isUserAdmin(supabase, user.id))) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  const { data: teamsNoImage, error: teamsErr } = await supabase
    .from('teams')
    .select('id')
    .is('image_url', null);
  if (teamsErr) return apiError('INTERNAL_ERROR', "Failed to preload team images", 500);

  const teamIds = (teamsNoImage ?? []).map((t: { id: string }) => t.id);
  if (teamIds.length === 0) {
    return NextResponse.json(success({ created: 0, skipped: 0 }));
  }

  const { data: existing, error: existingErr } = await supabase
    .from('team_image_candidates')
    .select('team_id')
    .in('team_id', teamIds)
    .eq('status', 'pending');
  if (existingErr) return apiError('INTERNAL_ERROR', "Failed to preload team images", 500);
  const skip = new Set((existing ?? []).map((r: { team_id: string }) => r.team_id));

  const rowsToInsert = teamIds
    .filter((id) => !skip.has(id))
    .map((team_id) => ({ team_id, status: 'pending' }));

  if (rowsToInsert.length === 0) {
    return NextResponse.json(success({ created: 0, skipped: skip.size }));
  }

  const { error: insErr } = await supabase.from('team_image_candidates').insert(rowsToInsert);
  if (insErr) return apiError('INTERNAL_ERROR', "Failed to preload team images", 500);

  return NextResponse.json(success({ created: rowsToInsert.length, skipped: skip.size }));
});
