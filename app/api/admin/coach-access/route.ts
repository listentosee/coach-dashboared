// disabled-coaches: included — changes one coach by ID, including a disabled one
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { updateUserById } from '@/lib/supabase/auth-admin';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const disableRosterConflict =
  "Archive this coach's students and teams before disabling. Revoke approval to block access now.";

const coachAccessSchema = z.object({
  coachId: z.string().uuid(),
  action: z.enum(['revoke', 'restore', 'disable', 'enable']),
});

export const POST = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');

  const { data: actor } = await session.from('profiles').select('role').eq('id', user.id).single();
  if (actor?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE');

  const { coachId, action } = coachAccessSchema.parse(await request.json().catch(() => null));
  if (coachId === user.id) return apiError('FORBIDDEN', 'Select a different coach account.', 403);

  const workload = getServiceRoleSupabaseClient();
  const { data: coach, error: lookupError } = await workload.from('profiles')
    .select('role, disabled_at').eq('id', coachId).maybeSingle();
  if (lookupError) return apiError('INTERNAL_ERROR', 'Could not load coach access.', 500);
  if (!coach) return apiError('NOT_FOUND', 'Coach account not found.', 404);
  if (coach.role !== 'coach') return apiError('FORBIDDEN', 'Select a coach account.', 403);
  if (action === 'restore' && coach.disabled_at) {
    return apiError('CONFLICT', 'Enable the coach before restoring approval.', 409);
  }

  if (action === 'enable' && !coach.disabled_at) {
    return apiError('CONFLICT', 'This coach is already enabled in Assist Coach.', 409);
  }

  if (action === 'disable') {
    const [competitors, teams] = await Promise.all([
      workload.from('competitors').select('id', { count: 'exact', head: true }).eq('coach_id', coachId),
      workload.from('teams').select('id', { count: 'exact', head: true }).eq('coach_id', coachId),
    ]);
    if (competitors.error || teams.error || competitors.count === null || teams.count === null) {
      return apiError('INTERNAL_ERROR', 'Could not load coach access.', 500);
    }
    if (competitors.count > 0 || teams.count > 0) {
      return apiError('CONFLICT', disableRosterConflict, 409);
    }
  }

  if (action === 'disable' || action === 'enable') {
    const { error } = await updateUserById(coachId, {
      ban_duration: action === 'disable' ? '876000h' : 'none',
    });
    if (error) return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }

  const changes = {
    revoke: { is_approved: false },
    restore: { is_approved: true },
    disable: { is_approved: false, disabled_at: coach.disabled_at ?? new Date().toISOString() },
    enable: { disabled_at: null },
  };
  let update = workload.from('profiles').update(changes[action]).eq('id', coachId).eq('role', 'coach');
  if (action === 'restore') update = update.is('disabled_at', null);
  const { data: saved, error: saveError } = await update.select('is_approved, disabled_at').maybeSingle();
  if (action === 'disable' && saveError?.code === '23514') {
    try {
      const { error } = await updateUserById(coachId, { ban_duration: 'none' });
      if (error) throw error;
    } catch {
      logger.warn('Could not lift coach ban after roster conflict');
      return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
    }
    return apiError('CONFLICT', disableRosterConflict, 409);
  }
  if (saveError) return apiError('INTERNAL_ERROR', 'Could not update coach access.', 500);
  if (!saved) {
    return apiError('CONFLICT', 'Coach access changed. Refresh and try again.', 409);
  }

  try {
    const { error } = await workload.from('activity_logs').insert({
      user_id: user.id,
      action: `admin_coach_${action}`,
      entity_type: 'profiles',
      entity_id: coachId,
      metadata: { coach_id: coachId },
    });
    if (error) throw error;
  } catch {
    logger.warn('Could not write coach access audit');
  }

  return NextResponse.json(success({ isApproved: saved.is_approved === true, disabled: Boolean(saved.disabled_at) }));
});
