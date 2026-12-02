import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@/lib/supabase/server';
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
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const cookieStore = await cookies();
    const report = await loadWblReport({
      client: supabase,
      actorId: user.id,
      actingCoachId: cookieStore.get('admin_coach_id')?.value || null,
      periodSlug: request.nextUrl.searchParams.get('period'),
      division: request.nextUrl.searchParams.get('division') ?? 'all',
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
  } catch {
    console.error('WBL export failed');
    return NextResponse.json({ error: 'Failed to export report' }, { status: 500 });
  }
}
