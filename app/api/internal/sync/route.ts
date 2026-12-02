import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logging/safe-logger';
import { syncAllCompetitorGameStats, syncAllTeamsWithGamePlatform } from '@/lib/integrations/game-platform/service';

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.INTERNAL_SYNC_SECRET;
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const presented = request.headers.get('x-internal-sync-secret') || bearer;
  return Boolean(secret && presented === secret);
}

async function handleSync({
  coachId,
  dryRun,
}: {
  coachId: string | null;
  dryRun: boolean;
}) {
  const supabase = getServiceRoleSupabaseClient();
  const competitorSummary = await syncAllCompetitorGameStats({
    supabase,
    dryRun,
    logger: console,
    coachId,
  });

  const teamSummary = await syncAllTeamsWithGamePlatform({
    supabase,
    dryRun,
    logger: console,
    coachId,
    allowCoachProvisioning: true,
  });

  return NextResponse.json({
    dryRun,
    summary: {
      competitors: competitorSummary,
      teams: teamSummary,
    },
  });
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const params = await request.json().catch(() => ({}));
    return await handleSync({ coachId: params.coachId ?? null, dryRun: Boolean(params.dryRun) });
  } catch {
    logger.error('Internal game platform sync failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return handleSync({
    coachId: request.nextUrl.searchParams.get('coachId'),
    dryRun: request.nextUrl.searchParams.get('dryRun') === 'true',
  });
}
