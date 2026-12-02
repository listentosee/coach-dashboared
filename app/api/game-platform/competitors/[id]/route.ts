import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { enqueueRosterJob } from '@/lib/jobs/queue';
import { logger } from '@/lib/logging/safe-logger';

const FEATURE_ENABLED = process.env.GAME_PLATFORM_INTEGRATION_ENABLED === 'true';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;

  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    const actingCoachId = isAdmin ? cookieStore.get('admin_coach_id')?.value || null : null;

    const coachId = isAdmin ? actingCoachId : user.id;
    if (!coachId) {
      return NextResponse.json({ error: 'Select a coach context to edit' }, { status: 403 });
    }

    const { data: competitor, error: competitorError } = await supabase
      .from('competitors')
      .select('id, game_platform_id')
      .eq('id', id)
      .eq('coach_id', coachId)
      .maybeSingle();

    if (competitorError || !competitor) {
      return NextResponse.json({ error: 'Competitor not found or access denied' }, { status: 404 });
    }

    if (!FEATURE_ENABLED || request.nextUrl.searchParams.get('dryRun') === 'true') {
      return NextResponse.json({ status: 'dry_run', featureEnabled: FEATURE_ENABLED, dryRun: true });
    }

    if (competitor.game_platform_id) {
      return NextResponse.json({ status: 'skipped_already_synced', featureEnabled: true, dryRun: false });
    }

    try {
      await enqueueRosterJob({ id: user.id, coachId, isAdmin }, {
        taskType: 'game_platform_onboard_competitors',
        competitorIds: [competitor.id],
      });
    } catch {
      logger.error('Could not queue competitor onboarding');
      return NextResponse.json({ error: 'Could not queue competitor onboarding' }, { status: 503 });
    }

    return NextResponse.json({ status: 'queued', featureEnabled: true, dryRun: false }, { status: 202 });
  } catch {
    logger.error('Could not queue competitor onboarding');
    return NextResponse.json({ error: 'Could not queue competitor onboarding' }, { status: 500 });
  }
}
