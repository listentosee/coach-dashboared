import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { recordAnnouncementSeen } from '@/lib/students/announcements';
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const seenSchema = z.object({ announcementId: z.string().uuid() });

export const POST = apiHandler(async (request: NextRequest) => {
  const { data: { user }, error: sessionError } = await createServerClient().auth.getUser();
  if (sessionError || !user) throw new AuthError('NOT_AUTHENTICATED');
  if (user.app_metadata?.account_type !== 'student') throw new AuthError('INSUFFICIENT_ROLE');

  const { announcementId } = seenSchema.parse(await request.json().catch(() => null));

  const supabase = getServiceRoleSupabaseClient();
  const { data: student, error } = await supabase.from('competitors')
    .select('id, status')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (error) {
    logger.error('Announcement view profile lookup failed');
    return apiError('INTERNAL_ERROR', 'Could not record the announcement view.', 500);
  }
  if (!student || student.status === 'pending') throw new AuthError('INSUFFICIENT_ROLE');
  await assertStudentCoachApproved(supabase, 'student_dashboard', student.id);

  const outcome = await recordAnnouncementSeen(supabase, announcementId, student.id);
  if (outcome === 'not_addressed') return apiError('NOT_FOUND', 'Announcement not found.', 404);
  if (outcome === 'failed') {
    logger.error('Announcement view write failed');
    return apiError('INTERNAL_ERROR', 'Could not record the announcement view.', 500);
  }
  return NextResponse.json(success({ recorded: true }), { headers: { 'Cache-Control': 'no-store' } });
});
