import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { z } from 'zod';
import { syncTeamWithGamePlatform } from '@/lib/integrations/game-platform/service';

const CreateTeamSchema = z.object({
  name: z.string().min(2, 'Team name must be at least 2 characters'),
  description: z.string().optional(),
  division: z.enum(['middle_school', 'high_school', 'college']).optional(),
  coach_id: z.string().uuid().optional(), // Optional for admins to specify coach
});

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Get authenticated user (verified)
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Check if user is admin and resolve acting context
    const isAdmin = await isUserAdmin(supabase, user.id);

    // Parse and validate request body
    const body = await request.json();
    const validatedData = CreateTeamSchema.parse(body);

    // Determine which coach_id to use
    let coachId = user.id;
    if (isAdmin) {
      const actingCoachId = cookieStore.get('admin_coach_id')?.value || null
      if (!actingCoachId) return apiError('FORBIDDEN', "Select a coach context to edit", 403)
      coachId = actingCoachId
    }

    // Check if team name already exists for this coach
    const { data: existingTeam, error: checkError } = await supabase
      .from('teams')
      .select('id, name')
      .eq('coach_id', coachId)
      .eq('name', validatedData.name)
      .single();

    if (existingTeam) {
      return apiError('INVALID_REQUEST', "A team with that name already exists", 400);
    }

    // Create the team
    const { data: team, error: createError } = await supabase
      .from('teams')
      .insert({
        coach_id: coachId,
        name: validatedData.name,
        description: validatedData.description || null,
        division: validatedData.division || null,
        status: 'forming',
      })
      .select()
      .single();

    if (createError) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to create team", 400);
    }

    // Log the activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'team_created',
        entity_type: 'team',
        entity_id: team.id,
        metadata: { 
          team_name: team.name,
          coach_id: coachId
        }
      });

    let gamePlatformSync: any = null;
    try {
      gamePlatformSync = await syncTeamWithGamePlatform({
        supabase,
        teamId: team.id,
      });
    } catch (syncError: any) {
      logger.error('Game Platform team sync failed after create');
      gamePlatformSync = { error: 'Could not sync the team with Game Platform' };
    }

    return NextResponse.json(success({
      team,
      message: 'Team created successfully',
      gamePlatformSync,
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof z.ZodError) {
      throw error;
    }
    
    logger.error('Error creating team:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
