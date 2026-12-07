// Admission: Public read requires the active profile update link capability and a token-scoped record lookup.
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { logger } from '@/lib/logging/safe-logger';

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) => {
  const limited = rejectPublicRateLimit(request, 'profile-read');
  if (limited) return limited;

  try {
    const { token } = await context.params;
    const supabase = await createScopedServerClient('coach_app');
    const competitorId = await findActiveProfileUpdateToken(token, supabase);
    if (!competitorId) {
      return apiError("NOT_FOUND", "Profile not found or token expired", 404);
    }

    await assertStudentCoachApproved(supabase, 'profile_read', competitorId);

    const { data: competitor, error } = await supabase
      .from('competitors')
      .select('*')
      .eq('id', competitorId)
      .eq('profile_update_token', token)
      .gt('profile_update_token_expires', new Date().toISOString())
      .maybeSingle();
    if (error) throw error;
    if (!competitor) {
      return apiError("NOT_FOUND", "Profile not found or token expired", 404);
    }

    const { auth_user_id: _authUserId, game_handle: _gameHandle, ...profile } = competitor;
    return NextResponse.json(success({ profile }));

  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    logger.error('Profile lookup failed');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
