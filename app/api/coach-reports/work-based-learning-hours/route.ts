import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@/lib/supabase/server';
import { loadWblReport } from '@/lib/reports/work-based-learning-hours';

export const dynamic = 'force-dynamic';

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

    return NextResponse.json(report, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    console.error('WBL report failed');
    return NextResponse.json({ error: 'Failed to load report' }, { status: 500 });
  }
}
