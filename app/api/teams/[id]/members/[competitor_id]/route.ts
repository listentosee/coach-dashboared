import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';

export const DELETE = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string; competitor_id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Get authenticated user
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Check if user is admin and resolve acting context
    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null)
    const { id: teamId, competitor_id } = await context.params
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403)
      }
      return apiError('FORBIDDEN', 'Coach access required', 403)
    }

    // Verify the team exists and user has access
    const query = supabase
      .from('teams')
      .select('id, name, coach_id')
      .eq('id', teamId)
      .eq('coach_id', roster.ownerId);

    const { data: team, error: teamError } = await query.single();

    if (teamError || !team) {
      return apiError('NOT_FOUND', "Team not found or access denied", 404);
    }

    // Get the team member details before deletion
    const { data: teamMember, error: memberError } = await supabase
      .from('team_members')
      .select('id, position')
      .eq('team_id', teamId)
      .eq('competitor_id', competitor_id)
      .maybeSingle();

    if (memberError) {
      logger.error('Failed to lookup team member before deletion');
      return apiError('INVALID_REQUEST', "Failed to load team member", 400);
    }

    if (teamMember) {
      // Remove the member from the team
      const { error: deleteError } = await supabase
        .from('team_members')
        .delete()
        .eq('team_id', teamId)
        .eq('competitor_id', competitor_id);

      if (deleteError) {
        logger.error('Database error:');
        return apiError('INVALID_REQUEST', "Failed to remove member", 400);
      }

      // Log the activity only when we actually removed a member
      await supabase
        .from('activity_logs')
        .insert({
          user_id: user.id,
          action: 'team_member_removed',
          entity_type: 'team_member',
          entity_id: teamMember.id,
          metadata: { 
            ...(roster.actor !== 'assistant' && { team_name: team.name }),
            competitor_id,
            position: teamMember.position,
            coach_id: team.coach_id,
            ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId })
          }
        });
    }

    return NextResponse.json(success({
      message: 'Member removed successfully',
      memberFound: Boolean(teamMember),
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Error removing team member:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
