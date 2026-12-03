import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { loadWblReport } from '@/lib/reports/work-based-learning-hours';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (request: NextRequest) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new AuthError('NOT_AUTHENTICATED');

    const period = request.nextUrl.searchParams.get('period');
    const division = request.nextUrl.searchParams.get('division') ?? 'all';

    const isAdminUser = await isUserAdmin(supabase, user.id);
    const actingCoach = cookieStore.get('admin_coach_id')?.value || null;
    const coachContextId = isAdminUser ? actingCoach : user.id;

    const statsClient = getServiceRoleSupabaseClient() ?? supabase;

    const report = await loadWblReport({
      userClient: supabase,
      statsClient,
      coachContextId,
      periodSlug: period,
      division,
    });

    return NextResponse.json(success(report), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ApiException) throw err;
    logger.error('WBL report failed');
    return apiError('INTERNAL_ERROR', "Failed to load report", 500);
  }
});
