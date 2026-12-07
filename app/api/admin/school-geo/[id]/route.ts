import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';
import { normalizeSchoolGeo } from '@/lib/analytics/school-geo';

export const dynamic = 'force-dynamic';

async function requireAdmin() {
  const supabase = createServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const admin = await isUserAdmin(supabase, user.id);
  if (!admin) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  return user;
}

const schoolGeoSchema = z.object({ school_geo: z.unknown().optional() });
const schoolIdSchema = z.object({ id: z.string().uuid() });

export const PUT = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireAdmin();

  const { school_geo } = schoolGeoSchema.parse(await req.json().catch(() => null));
  const { id } = schoolIdSchema.parse(await params);
  const schoolGeo = normalizeSchoolGeo(school_geo);
  const serviceSupabase = getServiceRoleSupabaseClient();

  const { data, error } = await excludeDisabledCoaches(
    serviceSupabase
      .from('profiles')
      .update({ school_geo: schoolGeo })
      .eq('id', id)
      .eq('role', 'coach')
      .select('id, school_geo'),
  ).single();

  if (error || !data) {
    return apiError('NOT_FOUND', "Coach not found", 404);
  }

  return NextResponse.json(success({
    ok: true,
    id: data.id,
    school_geo: normalizeSchoolGeo(data.school_geo),
  }));
});
