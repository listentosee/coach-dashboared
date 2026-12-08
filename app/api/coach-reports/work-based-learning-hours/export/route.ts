import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { readRosterOwnerDisplay } from '@/lib/coaches/roster-owner-display';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { loadWblReport } from '@/lib/reports/work-based-learning-hours';
import { buildWblWorkbook } from '@/lib/reports/wbl-workbook';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function contentDisposition(filename: string) {
  const safe = filename.replace(/["\r\n]/g, '').trim() || 'report.xlsx';
  const ascii = safe.replace(/[^\x20-\x7E]+/g, '') || 'report.xlsx';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export async function GET(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const period = request.nextUrl.searchParams.get('period');
    const division = request.nextUrl.searchParams.get('division') ?? 'all';

    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
    if (!roster.ok && roster.reason === 'not_a_coach') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const coachContextId = roster.ok ? roster.ownerId : null;

    const coachDisplay = roster.ok && roster.actor === 'assistant'
      ? await readRosterOwnerDisplay(roster.ownerId)
      : undefined;
    const statsClient = getServiceRoleSupabaseClient() ?? supabase;

    const report = await loadWblReport({
      userClient: supabase, statsClient, coachContextId, coachDisplay, periodSlug: period, division,
    });

    const buffer = await buildWblWorkbook(report);
    const coachSlug = (report.coach?.name ?? 'coach').replace(/[^a-zA-Z0-9]+/g, '_');
    const filename = `Work_Based_Learning_Hours_${coachSlug}_${report.period.slug}.xlsx`;

    return new NextResponse(buffer as any, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': contentDisposition(filename),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    logger.error('WBL export failed');
    return NextResponse.json({ error: 'Failed to export report' }, { status: 500 });
  }
}
