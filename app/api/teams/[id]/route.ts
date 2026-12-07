import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { deleteTeamFromGamePlatform } from '@/lib/integrations/game-platform/service';

export const DELETE = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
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
    const { id } = await context.params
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
      .eq('id', id)
      .eq('coach_id', roster.ownerId);

    const { data: team, error: teamError } = await query.single();

    if (teamError || !team) {
      return apiError('NOT_FOUND', "Team not found or access denied", 404);
    }

    // Validate that team has no members
    const { count: memberCount, error: countError } = await supabase
      .from('team_members')
      .select('*', { count: 'exact', head: true })
      .eq('team_id', id);

    if (countError) {
      return apiError('INVALID_REQUEST', "Failed to verify team members", 400);
    }

    if ((memberCount ?? 0) > 0) {
      return apiError('INVALID_REQUEST', "Cannot delete team with members. Remove all members first.", 400);
    }

    // Call MetaCTF API to delete team (before local deletion)
    let gamePlatformSync: any = null;
    try {
      gamePlatformSync = await deleteTeamFromGamePlatform({
        supabase,
        teamId: id,
      });
    } catch (syncError: any) {
      logger.error('Game Platform team deletion failed');
      // Don't block local deletion if API fails - log and continue
      gamePlatformSync = {
        error: 'Could not complete the Game Platform team deletion',
        status: 'api_error_continued'
      };
    }

    // Delete the team
    const { error: deleteError } = await supabase
      .from('teams')
      .delete()
      .eq('id', id);

    if (deleteError) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to delete team", 400);
    }

    // Log the activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'team_deleted',
        entity_type: 'team',
        entity_id: id,
        metadata: { 
          ...(roster.actor !== 'assistant' && { team_name: team.name }),
          coach_id: team.coach_id,
          ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId })
        }
      });

    return NextResponse.json(success({
      message: 'Team deleted successfully',
      gamePlatformSync,
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Error deleting team:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
