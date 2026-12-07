import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { syncTeamWithGamePlatform } from '@/lib/integrations/game-platform/service';

const updateTeamSchema = z.object({
  name: z.string().min(1).optional(),
  image_url: z.unknown().optional(),
  division: z.string().nullish(),
  status: z.string().nullish(),
});

export const PUT = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Check authentication
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Check if user is admin and resolve acting context
    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
    const { id: teamId } = await context.params;
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403);
      }
      return apiError('FORBIDDEN', 'Coach access required', 403);
    }

    // Get request body
    const { name, image_url, division, status } = updateTeamSchema.parse(await request.json().catch(() => null));
    if (image_url !== undefined) {
      return apiError('INVALID_REQUEST', "Use the team image route to change an image", 400);
    }

    // Build update object with only provided fields
    const updateData: any = {};
    if (name !== undefined) updateData.name = name;
    if (division !== undefined) updateData.division = division;
    if (status !== undefined) updateData.status = status;

    // Verify ownership when admin
    if (roster.actor === 'admin') {
      const { data: teamOwn } = await supabase.from('teams').select('id,coach_id').eq('id', teamId).single()
      if (!teamOwn || teamOwn.coach_id !== roster.ownerId) {
        return apiError('FORBIDDEN', "Target not owned by selected coach", 403)
      }
    }

    // Update team
    const { data: team, error } = await supabase
      .from('teams')
      .update(updateData)
      .eq('id', teamId)
      .eq('coach_id', roster.ownerId)
      .select()
      .single();

    if (error) {
      logger.error('Error updating team:');
      return apiError('INTERNAL_ERROR', "Failed to update team", 500);
    }

    let gamePlatformSync: Awaited<ReturnType<typeof syncTeamWithGamePlatform>> | { error: string } | null = null;
    if (roster.actor !== 'assistant') {
      try {
        gamePlatformSync = await syncTeamWithGamePlatform({
          supabase,
          teamId,
        });
      } catch {
        logger.error('Game Platform team sync failed after update');
        gamePlatformSync = { error: 'Could not sync the team with Game Platform' };
      }
    }

    return NextResponse.json(success({ team, gamePlatformSync }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('Error in team update:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
