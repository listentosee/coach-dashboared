import { resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient();

    // Get the authenticated user session
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Check if user is admin
    const roster = await resolveActingRoster(supabase, user.id, null);
    if (!roster.ok && roster.reason === 'not_a_coach') throw new AuthError('INSUFFICIENT_ROLE');

    const { id } = await context.params

    // Verify the team exists and user has access
    let query = supabase
      .from('teams')
      .select('id, name')
      .eq('id', id);

    if (roster.ok) query = query.eq('coach_id', roster.ownerId);

    const { data: team, error: teamError } = await query.single();

    if (teamError || !team) {
      return apiError('NOT_FOUND', "Team not found or access denied", 404);
    }

    // Fetch team members with competitor details
    const { data: members, error: membersError } = await supabase
      .from('team_members')
      .select(`
        id,
        competitor_id,
        position,
        joined_at,
        competitor:competitors(
          first_name,
          last_name,
          grade,
          email_school
        )
      `)
      .eq('team_id', id)
      .order('position', { ascending: true });

    if (membersError) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to fetch team members", 400);
    }

    return NextResponse.json(success({
      members: members || []
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Error fetching team members:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
