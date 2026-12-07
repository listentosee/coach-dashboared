import * as Sentry from '@sentry/nextjs';
import { error as apiError } from '@/lib/api/response';
import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';
import { logger } from '@/lib/logging/safe-logger';

export type StudentSurface =
  | 'profile_read'
  | 'profile_update'
  | 'send_participation'
  | 'parent_email_check'
  | 'activate'
  | 'student_dashboard'
  | 'saml_launch';

export async function isCoachApproved(
  supabase: AnySupabaseClient,
  competitorId: string,
): Promise<boolean> {
  try {
    const competitor = await supabase.from('competitors').select('coach_id').eq('id', competitorId).maybeSingle();
    if (competitor.error || !competitor.data?.coach_id) return false;

    const coach = await supabase.from('profiles').select('is_approved').eq('id', competitor.data.coach_id).maybeSingle();
    return !coach.error && coach.data?.is_approved === true;
  } catch {
    return false;
  }
}

export async function recordStudentAccessBlocked(
  supabase: AnySupabaseClient,
  surface: StudentSurface,
  competitorId: string,
): Promise<void> {
  try {
    const { error } = await supabase.from('activity_logs').insert({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: competitorId,
      metadata: { surface },
    });
    if (error) throw error;
  } catch {
    logger.warn('Could not write student access audit');
  }

  Sentry.captureMessage('Student access blocked', { level: 'warning', tags: { surface } });
}

export async function assertStudentCoachApproved(
  supabase: AnySupabaseClient,
  surface: StudentSurface,
  competitorId: string,
): Promise<void> {
  if (await isCoachApproved(supabase, competitorId)) return;

  await recordStudentAccessBlocked(supabase, surface, competitorId);
  apiError('UNAUTHORIZED', 'Unauthorized', 401);
}
