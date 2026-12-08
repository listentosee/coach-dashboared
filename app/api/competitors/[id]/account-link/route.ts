import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { isCoachApproved } from '@/lib/students/coach-approval';
import { issueActivationToken, provisionStudentAccount, StudentActivationDeniedError } from '@/lib/students/account';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const competitorParamSchema = z.object({ id: z.string().uuid() });
const approvalRequired = 'Available after your registration is approved.';

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');

  const cookieStore = await cookies();
  const roster = await resolveActingRoster(session, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
  if (!roster.ok) {
    if (roster.reason === 'admin_needs_context') {
      return apiError('FORBIDDEN', 'Select a coach context to edit', 403);
    }
    return apiError('FORBIDDEN', 'Coach access required', 403);
  }
  const coachId = roster.ownerId;

  const { id } = competitorParamSchema.parse(await context.params);
  const { data: competitor, error: competitorError } = await session
    .from('competitors').select('id, status').eq('id', id).eq('coach_id', coachId).single();
  if (competitorError || !competitor) {
    return apiError('NOT_FOUND', 'Competitor not found or access denied', 404);
  }
  if (competitor.status === 'pending') {
    return apiError('FORBIDDEN', 'Finish the competitor profile first.', 403);
  }

  // The verified workload keeps its own role while both insert policies check the target coach.
  const workload = getServiceRoleSupabaseClient();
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
      metadata: {
        coach_id: coachId,
        ...(user.id !== roster.ownerId && { roster_owner_id: coachId }),
      },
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
