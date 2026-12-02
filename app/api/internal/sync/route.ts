import { NextRequest, NextResponse } from 'next/server';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logging/safe-logger';
import { syncAllCompetitorGameStats, syncAllTeamsWithGamePlatform } from '@/lib/integrations/game-platform/service';

async function isAuthorized(request: NextRequest): Promise<boolean> {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const presented = request.headers.get('x-internal-sync-secret') || bearer;
  if (!isBoundedProof(presented)) return false;
  const expected = await readCredential('internalSync', 'coach_ingress');
  return matchesProof(presented, expected);
}

async function handleSync({
  coachId,
  dryRun,
}: {
  coachId: string | null;
  dryRun: boolean;
}) {
  const workload = await createScopedServerClient('coach_app');
  const supabase = getServiceRoleSupabaseClient();
  const competitorSummary = await syncAllCompetitorGameStats({
    supabase,
    workload,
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

async function handleRequest(request: NextRequest) {
  const invalid = rejectInvalidJsonRequest(request);
  if (invalid) return invalid;

  try {
    if (!await isAuthorized(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (request.method === 'POST') {
      const params = await request.json().catch(() => ({}));
      return await handleSync({ coachId: params.coachId ?? null, dryRun: Boolean(params.dryRun) });
    }
    return await handleSync({
      coachId: request.nextUrl.searchParams.get('coachId'),
      dryRun: request.nextUrl.searchParams.get('dryRun') === 'true',
    });
  } catch (error) {
    if (error instanceof CredentialUnavailableError || error instanceof ScopedIdentityUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
    }
    logger.error('Internal game platform sync failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = handleRequest;
export const POST = handleRequest;
