import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { isCoachApproved } from '@/lib/students/coach-approval';
import { issueActivationToken, provisionStudentAccount, StudentActivationDeniedError } from '@/lib/students/account';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { createServerClient } from '@/lib/supabase/server';

const competitorParamSchema = z.object({ id: z.string().uuid() });
const approvalRequired = 'Available after your registration is approved.';

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');

  const { data: profile } = await session.from('profiles').select('role').eq('id', user.id).single();
  if (profile?.role !== 'coach' && profile?.role !== 'admin') {
    return apiError('FORBIDDEN', 'Coach access required', 403);
  }

  const coachId = profile.role === 'admin' ? (await cookies()).get('admin_coach_id')?.value : user.id;
  if (!coachId) return apiError('FORBIDDEN', 'Select a coach context to edit', 403);

  const { id } = competitorParamSchema.parse(await context.params);
  const { data: competitor, error: competitorError } = await session
    .from('competitors').select('id, status').eq('id', id).eq('coach_id', coachId).single();
  if (competitorError || !competitor) {
    return apiError('NOT_FOUND', 'Competitor not found or access denied', 404);
  }
  if (competitor.status === 'pending') {
    return apiError('FORBIDDEN', 'Finish the competitor profile first.', 403);
  }

  // The coach_app INSERT policy also applies when an admin is acting as the coach.
  const workload = await createScopedServerClient('coach_app');
  if (!await isCoachApproved(workload, competitor.id)) {
    return apiError('COACH_NOT_APPROVED', approvalRequired, 403);
  }

  const { handle } = await provisionStudentAccount(workload, competitor.id);
  const { token, expiresAt } = await issueActivationToken(workload, competitor.id).catch((error: unknown) => {
    if (error instanceof StudentActivationDeniedError) {
      return apiError('COACH_NOT_APPROVED', approvalRequired, 403);
    }
    throw error;
  });

  try {
    const { error } = await workload.from('activity_logs').insert({
      user_id: user.id,
      action: 'account_link_issued',
      entity_type: 'competitor',
      entity_id: competitor.id,
      metadata: { coach_id: coachId },
    });
    if (error) throw error;
  } catch {
    logger.warn('Could not write account link audit');
  }

  const accountUrl = new URL('/auth/activate', request.nextUrl.origin);
  accountUrl.hash = new URLSearchParams({ t: token, h: handle }).toString();
  return NextResponse.json(success({ accountUrl: accountUrl.toString(), expiresAt }), {
    headers: { 'Cache-Control': 'no-store' },
  });
});
