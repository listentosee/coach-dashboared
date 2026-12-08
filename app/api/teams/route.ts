import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';

export const GET = apiHandler(async (request: NextRequest) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
    if (!roster.ok && roster.reason === 'not_a_coach') throw new AuthError('INSUFFICIENT_ROLE');
    const isAdmin = !roster.ok || roster.actor === 'admin';

    let query = supabase
      .from('teams')
      .select('id, name, coach_id, image_url, division, status, affiliation')
      .order('name', { ascending: true });

    if (roster.ok) query = query.eq('coach_id', roster.ownerId);

    const { data: teams, error: teamsError } = await query;

    if (teamsError) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to fetch teams", 400);
    }

    const transformedTeams = teams?.map(team => ({
      id: team.id,
      name: team.name,
      image_url: team.image_url,
      division: team.division,
      status: team.status ?? 'forming',
      affiliation: team.affiliation ?? null,
      ...(isAdmin && { coach_id: team.coach_id })
    })) || [];

    return NextResponse.json(success({
      teams: transformedTeams,
      isAdmin
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Error fetching teams:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
