import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';

export const GET = apiHandler(async (request: NextRequest) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    const coachContext = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null;

    let query = supabase
      .from('teams')
      .select('id, name, coach_id, image_url, division, status, affiliation')
      .order('name', { ascending: true });

    if (!isAdmin) {
      query = query.eq('coach_id', user.id);
    } else if (coachContext) {
      query = query.eq('coach_id', coachContext);
    }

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
