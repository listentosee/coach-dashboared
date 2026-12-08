import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { syncTeamWithGamePlatform } from '@/lib/integrations/game-platform/service';
import { AuditLogger } from '@/lib/audit/audit-logger';
import { logger } from '@/lib/logging/safe-logger';

const FEATURE_ENABLED = process.env.GAME_PLATFORM_INTEGRATION_ENABLED === 'true';

const teamParamSchema = z.object({ id: z.string().uuid() });
const dryRunSchema = z.enum(['true', 'false']).nullable();

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403);
      }
      return apiError('FORBIDDEN', 'Coach access required', 403);
    }

    const { id } = teamParamSchema.parse(await context.params);

    const teamQuery = supabase
      .from('teams')
      .select('id, coach_id')
      .eq('id', id)
      .eq('coach_id', roster.ownerId);

    const { data: team, error: teamError } = await teamQuery.maybeSingle();

    if (teamError || !team) {
      return apiError('NOT_FOUND', "Team not found or access denied", 404);
    }

    if (roster.actor === 'assistant') {
      return apiError('FORBIDDEN', 'Ask the head coach or an admin to sync this team.', 403);
    }

    const dryRunOverride = dryRunSchema.parse(request.nextUrl.searchParams.get('dryRun'));
    const dryRun = typeof dryRunOverride === 'string'
      ? dryRunOverride === 'true'
      : !FEATURE_ENABLED;

    const result = await syncTeamWithGamePlatform({
      supabase,
      teamId: id,
      dryRun,
    });

    // Log third-party data disclosure if sync was successful and not a dry run
    if (!dryRun && (result.status === 'synced' || result.status === 'created_team')) {
      // Get team members to log disclosure for each
      const { data: members } = await supabase
        .from('team_members')
        .select('competitor_id')
        .eq('team_id', id);

      if (members && members.length > 0) {
        // Log disclosure for each team member
        for (const member of members) {
          await AuditLogger.logDisclosure(supabase, {
            competitorId: member.competitor_id,
            disclosedTo: 'MetaCTF Game Platform',
            purpose: 'Team sync for cybersecurity competition participation',
            userId: user.id,
            rosterOwnerId: user.id !== roster.ownerId ? roster.ownerId : undefined,
            dataFields: ['first_name', 'last_name', 'email_school', 'grade', 'division'],
          });
        }
      }
    }

    return NextResponse.json(success({
      ...result,
      featureEnabled: FEATURE_ENABLED,
      dryRun,
    }));
  } catch (error: any) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Service temporarily unavailable", 503);
    }
    logger.error('Team sync to Game Platform failed');
    const upstreamStatus = error?.status;
    const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599
      ? upstreamStatus : 500;
    return apiError('TEAM_SYNC_FAILED', 'Failed to sync the team with Game Platform', status);
  }
});
