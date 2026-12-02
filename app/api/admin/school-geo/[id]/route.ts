import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { normalizeSchoolGeo } from '@/lib/analytics/school-geo';

export const dynamic = 'force-dynamic';

const profileId = z.string().uuid();
const savedSchoolGeo = z.object({
  id: profileId,
  school_geo: z.object({
    lat: z.number().finite().nullable(),
    lon: z.number().finite().nullable(),
    street_address: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    county: z.string().nullable(),
    zip: z.string().nullable(),
  }).strict(),
}).strict();

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!(await isUserAdmin(supabase, user.id))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }
    const target = profileId.safeParse((await params).id);
    if (!target.success) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });

    const coachId = target.data.toLowerCase();
    const schoolGeo = normalizeSchoolGeo((body as { school_geo?: unknown }).school_geo);
    const admin = await createScopedServerClient('coach_admin');
    const { data, error } = await admin.rpc('admin_set_coach_school_geo', {
      p_actor: user.id, p_coach: coachId, p_school_geo: schoolGeo,
    });
    if (error) throw error;
    if (data === null) return NextResponse.json({ error: 'Coach not found' }, { status: 404 });

    const saved = savedSchoolGeo.safeParse(data);
    if (!saved.success || saved.data.id !== coachId) {
      return NextResponse.json({ error: 'Failed to save school geography' }, { status: 500 });
    }
    return NextResponse.json({ ok: true, ...saved.data });
  } catch {
    return NextResponse.json({ error: 'Failed to save school geography' }, { status: 500 });
  }
}
