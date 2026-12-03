import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { syncTeamWithGamePlatform } from '@/lib/integrations/game-platform/service';
import { enqueueJob } from '@/lib/jobs/queue';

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
    const isAdmin = await isUserAdmin(supabase, user.id);
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    const { id: teamId, competitor_id } = await context.params
    const competitorId = competitor_id
    if (isAdmin && !actingCoachId) {
      return apiError('FORBIDDEN', "Select a coach context to edit", 403)
    }

    // Verify the team exists and user has access
    let query = supabase
      .from('teams')
      .select('id, name, coach_id')
      .eq('id', teamId);

    if (!isAdmin) {
      query = query.eq('coach_id', user.id);
    } else {
      query = query.eq('coach_id', actingCoachId as string)
    }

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
            team_name: team.name,
            competitor_id,
            position: teamMember.position,
            coach_id: team.coach_id
          }
        });
    }

    if (teamMember) {
      try {
        const { data: remainingMemberships } = await supabase
          .from('team_members')
          .select('team_id')
          .eq('competitor_id', competitorId)
          .limit(1);

        if (remainingMemberships?.length) {
          // The team gate does not establish ownership of the competitor.
          const { data: competitor } = await supabase
            .from('competitors')
            .select('id, game_platform_id')
            .eq('id', competitorId)
            .eq('coach_id', team.coach_id)
            .maybeSingle();

          if (competitor && !competitor.game_platform_id) {
            await enqueueJob({
              taskType: 'game_platform_onboard_competitors',
              payload: {
                competitorIds: [competitor.id],
                coachId: team.coach_id,
                initiatedByUserId: user.id,
                onlyActive: false,
                source: 'manual',
              },
            });
          }
        }
      } catch {
        logger.error('Could not queue competitor onboarding after team removal');
      }
    }

    let gamePlatformSync: Awaited<ReturnType<typeof syncTeamWithGamePlatform>> | { error: string };
    try {
      gamePlatformSync = await syncTeamWithGamePlatform({ supabase, teamId });
    } catch {
      logger.error('Game Platform team sync failed after member removal');
      gamePlatformSync = { error: 'Game Platform team sync failed' };
    }

    return NextResponse.json(success({
      message: 'Member removed successfully',
      memberFound: Boolean(teamMember),
      gamePlatformSync,
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Error removing team member:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
