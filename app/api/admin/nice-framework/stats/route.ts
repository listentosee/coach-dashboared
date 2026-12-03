import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

export const GET = apiHandler(async (): Promise<NextResponse> => {
  const supabase = createServerClient();

  // Check authentication and admin role
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  try {
    // Get count of work roles
    const { count, error: countError } = await supabase
      .from('nice_framework_work_roles')
      .select('work_role_id', { count: 'exact', head: true });

    if (countError) {
      throw countError;
    }

    // Get most recent created_at timestamp
    const { data: latest, error: latestError } = await supabase
      .from('nice_framework_work_roles')
      .select('created_at')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestError) {
      throw latestError;
    }

    return NextResponse.json(success({
      count: count || 0,
      lastUpdated: latest?.created_at || null,
    }));
  } catch {
    logger.error('[nice-framework-stats] Failed to fetch stats');
    return apiError('INTERNAL_ERROR', "Failed to fetch stats", 500);
  }
});

export const runtime = 'nodejs';
