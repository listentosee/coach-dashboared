import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { CoachOnboardingQueueUnavailableError, syncTeamWithGamePlatform } from '@/lib/integrations/game-platform/service';
import { enqueueRosterJob } from '@/lib/jobs/queue';

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; competitor_id: string }> }
) {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Get authenticated user
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check if user is admin and resolve acting context
    const isAdmin = await isUserAdmin(supabase, user.id);
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    const { id: teamId, competitor_id } = await context.params
    const competitorId = competitor_id
    if (isAdmin && !actingCoachId) {
      return NextResponse.json({ error: 'Select a coach context to edit' }, { status: 403 })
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
      return NextResponse.json({ error: 'Team not found or access denied' }, { status: 404 });
    }

    // Get the team member details before deletion
    const { data: teamMember, error: memberError } = await supabase
      .from('team_members')
      .select('id, position')
      .eq('team_id', teamId)
      .eq('competitor_id', competitor_id)
      .maybeSingle();

    if (memberError) {
      console.error('Failed to lookup team member before deletion', memberError);
      return NextResponse.json({ error: 'Failed to load team member' }, { status: 400 });
    }

    if (teamMember) {
      // Remove the member from the team
      const { error: deleteError } = await supabase
        .from('team_members')
        .delete()
        .eq('team_id', teamId)
        .eq('competitor_id', competitor_id);

      if (deleteError) {
        console.error('Database error:', deleteError);
        return NextResponse.json({ error: 'Failed to remove member: ' + deleteError.message }, { status: 400 });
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

    const queueActor = { id: user.id, coachId: team.coach_id, isAdmin };
    let competitorOnboarding: 'queued' | 'unavailable' | null = null;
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
            await enqueueRosterJob(queueActor, {
              taskType: 'game_platform_onboard_competitors',
              competitorIds: [competitor.id],
            });
            competitorOnboarding = 'queued';
          }
        }
      } catch {
        console.error('Could not queue competitor onboarding after team removal');
        competitorOnboarding = 'unavailable';
      }
    }

    let gamePlatformSync: Awaited<ReturnType<typeof syncTeamWithGamePlatform>> | { error: string; coachOnboarding?: { status: 'unavailable' } };
    try {
      gamePlatformSync = await syncTeamWithGamePlatform({ supabase, teamId, queueActor, logger: console });
    } catch (error) {
      console.error('Game Platform team sync failed after member removal');
      gamePlatformSync = error instanceof CoachOnboardingQueueUnavailableError
        ? { error: error.message, coachOnboarding: error.coachOnboarding }
        : { error: 'Game Platform team sync failed' };
    }

    return NextResponse.json({
      message: 'Member removed successfully',
      memberFound: Boolean(teamMember),
      ...(competitorOnboarding ? { competitorOnboarding: { status: competitorOnboarding } } : {}),
      gamePlatformSync,
    });

  } catch (error) {
    console.error('Error removing team member:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
