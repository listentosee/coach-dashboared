import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { enqueueJob } from '@/lib/jobs/queue';
import { logger } from '@/lib/logging/safe-logger';

const FEATURE_ENABLED = process.env.GAME_PLATFORM_INTEGRATION_ENABLED === 'true';

const competitorParamSchema = z.object({ id: z.string().uuid() });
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

    const isAdmin = await isUserAdmin(supabase, user.id);
    const actingCoachId = isAdmin ? cookieStore.get('admin_coach_id')?.value || null : null;

    const coachId = isAdmin ? actingCoachId : user.id;
    if (!coachId) {
      return apiError('FORBIDDEN', "Select a coach context to edit", 403);
    }

    const { id } = competitorParamSchema.parse(await context.params);

    const { data: competitor, error: competitorError } = await supabase
      .from('competitors')
      .select('id, game_platform_id')
      .eq('id', id)
      .eq('coach_id', coachId)
      .maybeSingle();

    if (competitorError || !competitor) {
      return apiError('NOT_FOUND', "Competitor not found or access denied", 404);
    }

    const dryRun = dryRunSchema.parse(request.nextUrl.searchParams.get('dryRun'));
    if (!FEATURE_ENABLED || dryRun === 'true') {
      return NextResponse.json(success({ status: 'dry_run', featureEnabled: FEATURE_ENABLED, dryRun: true }));
    }

    if (competitor.game_platform_id) {
      return NextResponse.json(success({ status: 'skipped_already_synced', featureEnabled: true, dryRun: false }));
    }

    await enqueueJob({
      taskType: 'game_platform_onboard_competitors',
      payload: { competitorIds: [competitor.id], coachId, initiatedByUserId: user.id, onlyActive: false, source: 'manual' },
    });

    return NextResponse.json(success({ status: 'queued', featureEnabled: true, dryRun: false }), { status: 202 });
  } catch (caught) {
    if (caught instanceof ApiException || caught instanceof z.ZodError) throw caught;
    logger.error('Could not queue competitor onboarding');
    return apiError('INTERNAL_ERROR', "Could not queue competitor onboarding", 500);
  }
});
